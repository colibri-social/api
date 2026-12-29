import { Emitter } from "./emitter.js";
import type { EngineContext } from "./engine-context.js";
import {
	DEFAULT_SWEEP_INTERVAL_MS,
	type NotifyWriteHint,
	type PendingWrite,
	type SpaceRevHint,
	type SyncEngineOptions,
} from "./engine-options.js";
import { PendingWrites } from "./pending-writes.js";
import { KeyedWorkQueue, type PushOptions } from "./queue.js";
import { SpaceRegistrations } from "./registrations.js";
import { RepoHosts } from "./repo-hosts.js";
import { decodeKey, encodeKey } from "./repo-key.js";
import { RepoSync } from "./repo-sync.js";
import { RepoWorker } from "./repo-worker.js";
import { SpaceActivity } from "./space-activity.js";
import { SpaceRevisions } from "./space-revisions.js";
import { SpaceSweeper } from "./space-sweeper.js";
import type { RepoChange, SyncEvents } from "./types.js";
import { inlineVerifier, type Verifier, VerifierPool } from "./verify-pool.js";

const REGISTRATION_TICK_MS = 30_000;

export class SpaceSyncEngine {
	private readonly verifier: Verifier;
	private readonly ownsVerifier: boolean;
	private readonly queue: KeyedWorkQueue;
	private readonly events = new Emitter<SyncEvents>();
	private readonly activity: SpaceActivity;
	private readonly registrations: SpaceRegistrations;
	private readonly revisions: SpaceRevisions;
	private readonly sweeper: SpaceSweeper;
	private readonly worker: RepoWorker;
	private readonly writes: PendingWrites;
	private readonly hosts: RepoHosts;
	private readonly now: () => Date;
	private sweepTimer: NodeJS.Timeout | null = null;
	private registrationTimer: NodeJS.Timeout | null = null;
	private started = false;
	private paused = false;

	constructor(private readonly options: SyncEngineOptions) {
		this.now = options.now ?? (() => new Date());
		this.activity = new SpaceActivity(options.idle, this.now);
		this.hosts = new RepoHosts(options, (...args) => this.log(...args), this.now);

		this.registrations = new SpaceRegistrations(options, {
			now: this.now,
			log: (...args) => this.log(...args),
			isPaused: () => this.paused,
			isIdle: (space) => this.activity.isIdle(space),
			markActive: (space) => this.activity.markActive(space),
			dropSpace: (space) => this.dropSpace(space),
			checkSpaceRev: (space, spaceRev) => this.revisions.check(space, spaceRev),
		});

		this.ownsVerifier = options.verifier === undefined;

		this.verifier =
			options.verifier ??
			(options.workerThreads
				? new VerifierPool({
						size: options.workerThreads,
						onWorkerDied: (error) => this.log("verify.workerDied", { error }),
					})
				: inlineVerifier());

		const repos =
			options.repos ??
			new RepoSync({
				client: options.client,
				store: options.store,
				hosts: options.hosts,
				keys: options.keys,
				verifier: this.verifier,
				log: (...args) => this.log(...args),
				...(options.pageLimit === undefined ? {} : { pageLimit: options.pageLimit }),
				...(options.maxRepoBytes === undefined ? {} : { maxRepoBytes: options.maxRepoBytes }),
			});

		this.queue = new KeyedWorkQueue((key) => this.worker.run(key), {
			concurrency: options.concurrency ?? 16,
			onError: (key, error) => {
				const { space, author } = decodeKey(key);

				this.emit("failed", space, author, error);
			},
		});

		const context: EngineContext = {
			options,
			now: this.now,
			log: (...args) => this.log(...args),
			emit: (event, ...args) => this.emit(event, ...args),
			isPaused: () => this.paused,
			dropSpace: (space) => this.dropSpace(space),
			removeRepo: (space, author) => this.removeRepo(space, author),
			forgetRepo: (space, author) => this.forgetRepo(space, author),
		};

		this.writes = new PendingWrites(context, this.queue);

		this.revisions = new SpaceRevisions(context, this.registrations, (space, author, hint) =>
			this.notifyWrite(space, author, hint),
		);

		this.sweeper = new SpaceSweeper(context, {
			activity: this.activity,
			hosts: this.hosts,
			queue: this.queue,
			registrations: this.registrations,
			revisions: this.revisions,
			writes: this.writes,
		});

		this.worker = new RepoWorker(context, {
			hosts: this.hosts,
			registrations: this.registrations,
			repos,
			writes: this.writes,
		});
	}

	on<K extends keyof SyncEvents>(event: K, listener: SyncEvents[K]): () => void {
		return this.events.on(event, listener);
	}

	private emit<K extends keyof SyncEvents>(event: K, ...args: Parameters<SyncEvents[K]>): void {
		this.events.emit(event, ...args);
	}

	private log(
		event: string,
		detail: Record<string, unknown>,
		level: "debug" | "warn" = "warn",
	): void {
		this.options.log?.(event, detail, level);
	}

	async start(): Promise<void> {
		if (this.started) return;

		this.started = true;
		this.paused = false;
		this.queue.resume();
		this.writes.requeue();
		await this.hosts.load();
		await this.registrations.load();

		if (this.paused) return;

		const interval = this.options.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;

		this.sweepTimer = setInterval(() => void this.sweep(), interval);
		this.sweepTimer.unref?.();

		this.registrationTimer = setInterval(
			() => void this.registrations.renewDue(),
			REGISTRATION_TICK_MS,
		);

		this.registrationTimer.unref?.();
		await this.sweep();
	}

	pause(): void {
		this.started = false;
		this.paused = true;

		if (this.sweepTimer) clearInterval(this.sweepTimer);

		this.sweepTimer = null;

		if (this.registrationTimer) clearInterval(this.registrationTimer);

		this.registrationTimer = null;
		this.writes.clearChases();
		this.queue.stop();
	}

	async stop(): Promise<void> {
		this.pause();

		if (this.ownsVerifier) await this.verifier.close();
	}

	notifyWrite(space: string, author: string, hint: NotifyWriteHint = {}): void {
		if ((hint.trigger ?? "notify") !== "sweep") this.activity.markActive(space);
		if (hint.spaceRev) this.revisions.track(space, hint.spaceRev, hint.prevSpaceRev);

		this.writes.add(space, author, hint);
	}

	hostNotified(author: string): Promise<void> {
		return this.hosts.notified(author);
	}

	identityChanged(author: string): void {
		void this.options.hosts
			.forget?.(author)
			.catch((error: unknown) => this.log("forgetHost.failed", { author, error }));
	}

	wake(space: string): void {
		this.registrations.wake(space);
	}

	publish(change: RepoChange): void {
		this.emit("changed", change);
	}

	notifyRepoRemoved(space: string, author: string, hint: SpaceRevHint = {}): void {
		if (hint.spaceRev) this.revisions.track(space, hint.spaceRev, hint.prevSpaceRev);

		void this.removeRepo(space, author).catch((error: unknown) =>
			this.log("removeRepo.failed", { space, author, error }),
		);
	}

	async confirmSpaceDeleted(space: string): Promise<void> {
		await this.registrations.renew(space);
	}

	async renewLapsedRegistration(space: string, spaceRev: string): Promise<void> {
		this.activity.markActive(space);
		await this.registrations.renew(space);

		const checkpoint = this.revisions.get(space);

		if (checkpoint === undefined) {
			await this.sweepSpace(space, { urgent: true });

			return;
		}

		if (spaceRev <= checkpoint) return;

		await this.catchUp(space);
	}

	private async removeRepo(space: string, author: string): Promise<void> {
		await this.options.store.dropRepo(space, author);
		this.forgetRepo(space, author);
		this.emit("repoGone", space, author);
	}

	isIdle(space: string): boolean {
		return this.activity.isIdle(space);
	}

	pendingWrites(): PendingWrite[] {
		return this.writes.list();
	}

	catchUp(space: string): Promise<void> {
		return this.revisions.catchUp(space);
	}

	sweep(): Promise<void> {
		return this.sweeper.sweep();
	}

	sweepSpace(space: string, options: PushOptions = {}): Promise<void> {
		return this.sweeper.sweepSpace(space, options);
	}

	drain(): Promise<void> {
		return this.writes.drain();
	}

	notifySpaceDeleted(space: string): void {
		void this.dropSpace(space).catch((error: unknown) =>
			this.log("dropSpace.failed", { space, error }),
		);
	}

	private forgetRepo(space: string, author: string): void {
		this.writes.forget(encodeKey(space, author));
	}

	private async dropSpace(space: string): Promise<void> {
		this.registrations.forget(space);
		this.revisions.forget(space);
		this.activity.forget(space);
		this.writes.forgetSpace(space);
		this.sweeper.forgetSpace(space);

		await this.options.credentials.invalidate(space);
		await this.options.store.dropSpace(space);
		this.emit("spaceDeleted", space);
	}

	get queueStats(): { pending: number; running: number } {
		const { pending, running } = this.queue.stats;

		return { pending, running };
	}
}
