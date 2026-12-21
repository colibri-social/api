import type {
	KemKeyResolver,
	SpaceClient,
	SpaceCredentials,
	WriterEntry,
} from "@colibri-social/space";
import {
	emptySetHash,
	REPO_REMOVED_TYPE,
	SpaceCredentialError,
	setHashToBase64,
	XrpcError,
} from "@colibri-social/space";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { Emitter } from "./emitter.js";
import { HostBackoff, rateLimitDelayMs } from "./host-backoff.js";
import { KeyedWorkQueue, type PushOptions } from "./queue.js";
import { RepoSync, type RepoSyncOutcome } from "./repo-sync.js";
import type {
	ChangeTiming,
	RepoChange,
	RepoCursor,
	RepoHostResolver,
	SyncEvents,
	SyncLog,
	SyncStore,
	SyncTrigger,
} from "./types.js";
import { inlineVerifier, type Verifier, VerifierPool } from "./verify-pool.js";

const hostLacksSpaces = (error: unknown): boolean => {
	return (
		error instanceof XrpcError &&
		error.code === "InvalidToken" &&
		error.message.includes("Atproto-Space")
	);
};

const lacksKemKey = (error: unknown): boolean => {
	if (!(error instanceof Error)) return false;
	if (error.name === "MissingKemKeyError") return true;

	return error.cause instanceof Error && error.cause.name === "MissingKemKeyError";
};

export const signalsSpacesUnsupported = (error: unknown): boolean => {
	return hostLacksSpaces(error) || lacksKemKey(error);
};

const causeCode = (error: Error): unknown => {
	const cause = error.cause;

	if (typeof cause !== "object" || cause === null) {
		return undefined;
	}

	return (cause as { code?: unknown }).code;
};

export const hostIncompatibility = (error: unknown): string | null => {
	if (error instanceof XrpcError) {
		if (error.status === 400 && error.message.includes("invalid space URI")) {
			return "invalidSpaceUri";
		}

		if (error.status === 401 && error.message.includes("bad space ref")) {
			return "badSpaceRef";
		}

		if (
			error.status === 401 &&
			error.code === "AuthenticationRequired" &&
			error.message === "authentication required"
		) {
			return "credentialRejected";
		}

		if (error.status === 404 && error.code === "UpstreamFailure") {
			return "hostGone";
		}

		return null;
	}

	if (error instanceof Error && causeCode(error) === "ENOTFOUND") {
		return "hostNotFound";
	}

	return null;
};

export type NotifyWriteHint = {
	rev?: string;
	spaceRev?: string;
	prevSpaceRev?: string;
	setHashBase64?: string;
	trigger?: SyncTrigger;
	notifiedAt?: number;
};

export type PendingWrite = {
	space: string;
	author: string;
	hint: NotifyWriteHint;
};

export type SpaceRevHint = {
	spaceRev?: string;
	prevSpaceRev?: string;
};

export type IdlePolicy = {
	idleAfterMs: number;
	idleSweepIntervalMs: number;
};

export type SyncEngineOptions = {
	client: SpaceClient;
	credentials: SpaceCredentials;
	store: SyncStore;
	hosts: RepoHostResolver;
	keys: KemKeyResolver;
	concurrency?: number;
	sweepIntervalMs?: number;
	maxBackoffMs?: number;
	pageLimit?: number;
	maxRepoBytes?: number;
	registrationRenewMarginMs?: number;
	canRenew?: (space: string) => Promise<boolean>;
	idle?: IdlePolicy;
	maxChaseAttempts?: number;
	chaseDelaysMs?: readonly number[];
	workerThreads?: number;
	verifier?: Verifier;
	repos?: Pick<RepoSync, "sync">;
	now?: () => Date;
	log?: SyncLog;
};

const KEY_SEPARATOR = " ";

const encodeKey = (space: string, author: string) => {
	return `${space}${KEY_SEPARATOR}${author}`;
};

const decodeKey = (key: string) => {
	const [space = "", author = ""] = key.split(KEY_SEPARATOR);

	return { space, author };
};

const REGISTRATION_TICK_MS = 30_000;
const REGISTRATION_RETRY_BASE_MS = 5_000;
const REGISTRATION_RETRY_MAX_MS = 60_000;
export const PENDING_WRITE_TTL_MS = 15 * 60_000;
const DEFAULT_RENEW_MARGIN_MS = 120_000;
const DEFAULT_CHASE_ATTEMPTS = 3;
const DEFAULT_CHASE_DELAYS_MS = [250, 1_000, 3_000];
const HINT_SATISFIED_WINDOW_MS = 1_000;
const HOST_PARK_FAILURES = 3;
const EMPTY_REPROBE_MS = 60 * 60 * 1000;
const EMPTY_SET_HASH = setHashToBase64(emptySetHash());

const isKnownEmpty = (cursor: RepoCursor) => {
	return (
		cursor.state === "active" &&
		cursor.appliedRev === null &&
		cursor.setHashBase64 === EMPTY_SET_HASH
	);
};

const tracer = trace.getTracer("colibri-space-sync");

const backoffFor = (failures: number, maxMs: number) => {
	return Math.min(maxMs, 2 ** Math.min(failures, 30) * 1000);
};

const spreadFraction = (key: string): number => {
	let hash = 0;

	for (let index = 0; index < key.length; index++) {
		hash = (hash * 31 + key.charCodeAt(index)) >>> 0;
	}

	return hash / 0x1_0000_0000;
};

const laterRev = (a: string | null, b: string | null): string | null => {
	if (!a) return b;
	if (!b) return a;

	return a > b ? a : b;
};

type SyncedOutcome = Exclude<RepoSyncOutcome, { kind: "gone" }>;

type PendingTarget = {
	rev: string | null;
	setHashBase64: string | null;
	trigger: SyncTrigger;
	notifiedAt: number;
	attempts: number;
};

type RegistrationState = {
	expiresAt: Date | null;
	registeredAt: Date | null;
	retryAt: Date | null;
	failures: number;
	dormant: boolean;
	released: boolean;
};

const isMissingDelegation = (error: unknown): boolean => {
	return error instanceof SpaceCredentialError && error.reason === "noDelegationToken";
};

const isSpaceDeleted = (error: unknown): boolean => {
	return error instanceof SpaceCredentialError && error.reason === "spaceDeleted";
};

export class SpaceSyncEngine {
	private readonly repos: Pick<RepoSync, "sync">;
	private readonly verifier: Verifier;
	private readonly ownsVerifier: boolean;
	private readonly queue: KeyedWorkQueue;
	private readonly events = new Emitter<SyncEvents>();
	private readonly targets = new Map<string, PendingTarget>();
	private readonly appliedRevs = new Map<string, string>();
	private readonly advancedAt = new Map<string, number>();
	private readonly emptyProbedAt = new Map<string, number>();
	private readonly chaseTimers = new Map<string, NodeJS.Timeout>();
	private readonly spaceRevs = new Map<string, string>();
	private readonly catchingUp = new Set<string>();
	private readonly registrations = new Map<string, RegistrationState>();
	private readonly registering = new Map<string, Promise<void>>();
	private readonly parkedHosts = new Set<string>();
	private readonly activeAt = new Map<string, number>();
	private readonly sweptAt = new Map<string, number>();
	private readonly now: () => Date;
	private readonly hostBackoff: HostBackoff;
	private sweepTimer: NodeJS.Timeout | null = null;
	private registrationTimer: NodeJS.Timeout | null = null;
	private started = false;
	private sweeping = false;
	private renewing = false;
	private paused = false;

	constructor(private readonly options: SyncEngineOptions) {
		this.now = options.now ?? (() => new Date());
		this.hostBackoff = new HostBackoff(() => this.now().getTime());
		this.ownsVerifier = options.verifier === undefined;

		this.verifier =
			options.verifier ??
			(options.workerThreads
				? new VerifierPool({
						size: options.workerThreads,
						onWorkerDied: (error) => this.log("verify.workerDied", { error }),
					})
				: inlineVerifier());

		this.repos =
			options.repos ??
			new RepoSync({
				client: options.client,
				store: options.store,
				hosts: options.hosts,
				keys: options.keys,
				verifier: this.verifier,
				...(options.pageLimit === undefined ? {} : { pageLimit: options.pageLimit }),
				...(options.maxRepoBytes === undefined ? {} : { maxRepoBytes: options.maxRepoBytes }),
			});

		this.queue = new KeyedWorkQueue((key) => this.syncOne(key), {
			concurrency: options.concurrency ?? 16,
			onError: (key, error) => {
				const { space, author } = decodeKey(key);

				this.emit("failed", space, author, error);
			},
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
		this.requeuePending();
		await this.loadParkedHosts();
		await this.loadRegistrations();

		if (this.paused) return;

		const interval = this.options.sweepIntervalMs ?? 300_000;

		this.sweepTimer = setInterval(() => void this.sweep(), interval);
		this.sweepTimer.unref?.();

		this.registrationTimer = setInterval(
			() => void this.renewRegistrations(),
			REGISTRATION_TICK_MS,
		);

		this.registrationTimer.unref?.();
		await this.sweep();
	}

	pendingWrites(): PendingWrite[] {
		return [...this.targets].map(([key, target]) => {
			const { space, author } = decodeKey(key);

			return {
				space,
				author,
				hint: {
					...(target.rev ? { rev: target.rev } : {}),
					...(target.setHashBase64 ? { setHashBase64: target.setHashBase64 } : {}),
					trigger: target.trigger,
					notifiedAt: target.notifiedAt,
				},
			};
		});
	}

	pause(): void {
		this.started = false;
		this.paused = true;

		if (this.sweepTimer) clearInterval(this.sweepTimer);

		this.sweepTimer = null;

		if (this.registrationTimer) clearInterval(this.registrationTimer);

		this.registrationTimer = null;
		this.clearChases();
		this.queue.stop();
	}

	async stop(): Promise<void> {
		this.pause();

		if (this.ownsVerifier) await this.verifier.close();
	}

	async hostNotified(author: string): Promise<void> {
		if (this.parkedHosts.size === 0) return;

		const host = await this.hostOf(author);

		if (host === null || !this.parkedHosts.has(host)) return;

		this.parkedHosts.delete(host);

		await this.options.store
			.unparkHost?.(host)
			.catch((error: unknown) => this.log("unparkHost.failed", { host, error }));

		this.log("host.unparked", { host, reason: "notified" });
	}

	notifyWrite(space: string, author: string, hint: NotifyWriteHint = {}): void {
		if ((hint.trigger ?? "notify") !== "sweep") this.markActive(space);
		if (hint.spaceRev) this.trackSpaceRev(space, hint.spaceRev, hint.prevSpaceRev);

		const key = encodeKey(space, author);
		const rev = hint.rev ?? null;

		if (rev && this.isApplied(key, rev)) {
			this.log("repo.notifySkipped", { space, author, rev }, "debug");

			return;
		}

		const existing = this.targets.get(key);

		this.targets.set(key, {
			rev: laterRev(existing?.rev ?? null, rev),
			setHashBase64: hint.setHashBase64 ?? existing?.setHashBase64 ?? null,
			trigger: existing?.trigger ?? hint.trigger ?? "notify",
			notifiedAt: existing?.notifiedAt ?? hint.notifiedAt ?? Date.now(),
			attempts: existing?.attempts ?? 0,
		});

		this.cancelChase(key);
		this.queue.push(key, { urgent: (hint.trigger ?? "notify") !== "sweep" });
	}

	publish(change: RepoChange): void {
		this.emit("changed", change);
	}

	notifyRepoRemoved(space: string, author: string, hint: SpaceRevHint = {}): void {
		if (hint.spaceRev) this.trackSpaceRev(space, hint.spaceRev, hint.prevSpaceRev);

		void this.removeRepo(space, author).catch((error: unknown) =>
			this.log("removeRepo.failed", { space, author, error }),
		);
	}

	async confirmSpaceDeleted(space: string): Promise<void> {
		await this.register(space, this.trackSpace(space));
	}

	async renewLapsedRegistration(space: string, spaceRev: string): Promise<void> {
		this.markActive(space);
		await this.register(space, this.trackSpace(space));

		const checkpoint = this.spaceRevs.get(space);

		if (checkpoint === undefined) {
			await this.sweepSpace(space);

			return;
		}

		if (spaceRev <= checkpoint) return;

		await this.catchUp(space);
	}

	isIdle(space: string): boolean {
		const policy = this.options.idle;

		if (!policy) return false;

		const activeAt = this.activeAt.get(space);

		return activeAt === undefined || this.now().getTime() - activeAt >= policy.idleAfterMs;
	}

	private requeuePending(): void {
		const freshSince = Date.now() - PENDING_WRITE_TTL_MS;

		for (const [key, target] of this.targets) {
			if (target.notifiedAt < freshSince) {
				this.targets.delete(key);

				continue;
			}

			this.queue.push(key, { urgent: target.trigger !== "sweep" });
		}
	}

	private markActive(space: string): void {
		if (this.options.idle) this.activeAt.set(space, this.now().getTime());
	}

	private idleSweepDue(space: string): boolean {
		const policy = this.options.idle;

		if (!policy || !this.isIdle(space)) return true;

		const now = this.now().getTime();
		let sweptAt = this.sweptAt.get(space);

		if (sweptAt === undefined) {
			sweptAt = now - spreadFraction(space) * policy.idleSweepIntervalMs;
			this.sweptAt.set(space, sweptAt);
		}

		return now - sweptAt >= policy.idleSweepIntervalMs;
	}

	private async removeRepo(space: string, author: string): Promise<void> {
		await this.options.store.dropRepo(space, author);
		this.forgetRepo(space, author);
		this.emit("repoGone", space, author);
	}

	private applyWriter(space: string, entry: WriterEntry): Promise<void> {
		if (entry.$type === REPO_REMOVED_TYPE) return this.removeRepo(space, entry.repo);

		this.notifyWrite(space, entry.repo, { rev: entry.repoRev, trigger: "sweep" });

		return Promise.resolve();
	}

	private trackSpaceRev(space: string, spaceRev: string, prevSpaceRev?: string): void {
		const checkpoint = this.spaceRevs.get(space);

		if (checkpoint === undefined) {
			if (!prevSpaceRev) this.spaceRevs.set(space, spaceRev);

			return;
		}

		if (spaceRev <= checkpoint) return;

		if (prevSpaceRev && prevSpaceRev <= checkpoint) {
			this.spaceRevs.set(space, spaceRev);

			return;
		}

		this.log("space.revGap", { space, checkpoint, prevSpaceRev, spaceRev }, "debug");
		void this.catchUp(space);
	}

	async catchUp(space: string): Promise<void> {
		if (this.catchingUp.has(space)) return;

		this.catchingUp.add(space);

		try {
			let latest = this.spaceRevs.get(space) ?? null;

			for await (const entry of this.options.client.allWriters(space, latest ?? undefined)) {
				latest = laterRev(latest, entry.spaceRev);
				await this.applyWriter(space, entry);
			}

			if (latest) this.spaceRevs.set(space, latest);
		} catch (error) {
			if (isSpaceDeleted(error)) {
				await this.dropSpace(space);

				return;
			}

			if (await this.park(space, error)) return;

			this.log("catchUp.failed", { space, error });
		} finally {
			this.catchingUp.delete(space);
		}
	}

	wake(space: string): void {
		const state = this.registrations.get(space);

		if (!state?.dormant) return;

		state.dormant = false;
		state.retryAt = null;
		state.failures = 0;
		this.log("space.woken", { space }, "debug");
	}

	notifySpaceDeleted(space: string): void {
		void this.dropSpace(space).catch((error: unknown) =>
			this.log("dropSpace.failed", { space, error }),
		);
	}

	async drain(): Promise<void> {
		await this.queue.onIdle();

		while (this.chaseTimers.size > 0) {
			await new Promise((resolve) => setTimeout(resolve, this.longestChaseDelay()));
			await this.queue.onIdle();
		}
	}

	async sweep(): Promise<void> {
		if (this.sweeping) {
			this.log("sweep.skipped", {}, "debug");

			return;
		}

		this.sweeping = true;

		try {
			await this.loadParkedHosts();

			const spaces = await this.options.store.listSpaces();

			for (const space of spaces) {
				if (this.paused) break;
				if (this.registrations.get(space.uri)?.dormant) continue;
				if (!this.idleSweepDue(space.uri)) continue;

				if (!(await this.sweepEligible(space.uri))) {
					this.log("sweep.idle", { space: space.uri }, "debug");

					continue;
				}

				await this.sweepSpace(space.uri).catch(async (error) => {
					if (await this.park(space.uri, error)) return;

					this.log("sweep.failed", { space: space.uri, error });
				});
			}
		} catch (error) {
			this.log("sweep.aborted", { error });
		} finally {
			this.sweeping = false;
		}
	}

	async sweepSpace(space: string, options: PushOptions = {}): Promise<void> {
		this.sweptAt.set(space, this.now().getTime());

		if (!(await this.ensureRegistered(space))) return;

		const cursors = new Map<string, RepoCursor>();

		for (const cursor of await this.options.store.listCursors(space)) {
			cursors.set(cursor.author, cursor);

			if (cursor.appliedRev) {
				this.appliedRevs.set(encodeKey(space, cursor.author), cursor.appliedRev);
			}
		}

		const seen = new Set<string>();
		const removed = new Set<string>();
		const stale: string[] = [];
		let latest = this.spaceRevs.get(space) ?? null;

		try {
			for await (const entry of this.options.client.allWriters(space)) {
				latest = laterRev(latest, entry.spaceRev);

				if (entry.$type === REPO_REMOVED_TYPE) {
					removed.add(entry.repo);

					continue;
				}

				seen.add(entry.repo);

				const cursor = cursors.get(entry.repo);

				if (this.shouldSync(cursor, entry.repoRev)) stale.push(encodeKey(space, entry.repo));
			}
		} catch (error) {
			if (isSpaceDeleted(error)) {
				await this.dropSpace(space);

				return;
			}

			if (await this.park(space, error)) return;

			throw error;
		}

		const expected = new Set(await this.expectedRepos(space));

		for (const repo of expected) {
			if (seen.has(repo) || removed.has(repo)) continue;
			if (!this.mayHaveAdvanced(encodeKey(space, repo), cursors.get(repo))) continue;

			stale.push(encodeKey(space, repo));
		}

		const hosted = await this.hostedAuthors(space, [...new Set([...seen, ...cursors.keys()])]);

		for (const [author, cursor] of cursors) {
			if (seen.has(author) || hosted.has(author)) continue;

			const kept = expected.has(author) || cursor.state === "gone";

			if (kept && !removed.has(author)) continue;

			await this.removeRepo(space, author);
		}

		if (latest) this.spaceRevs.set(space, latest);

		this.queue.pushAll(
			stale.filter((key) => !hosted.has(decodeKey(key).author)),
			options,
		);
	}

	private async hostedAuthors(space: string, authors: string[]): Promise<Set<string>> {
		if (!this.options.store.hostedAuthors || authors.length === 0) return new Set();

		const hosted = await this.options.store
			.hostedAuthors(space, authors)
			.catch((error: unknown) => {
				this.log("hostedAuthors.failed", { space, error });

				return authors;
			});

		return new Set(hosted);
	}

	private async isHosted(space: string, author: string): Promise<boolean> {
		if (!this.options.store.isHosted) return false;

		return this.options.store.isHosted(space, author);
	}

	private async sweepEligible(space: string): Promise<boolean> {
		if (!this.options.store.sweepEligible) return true;

		return this.options.store.sweepEligible(space).catch((error: unknown) => {
			this.log("sweepEligible.failed", { space, error });

			return true;
		});
	}

	private async expectedRepos(space: string): Promise<string[]> {
		if (!this.options.store.expectedRepos) return [];

		return this.options.store.expectedRepos(space).catch((error: unknown) => {
			this.log("expectedRepos.failed", { space, error });

			return [];
		});
	}

	private mayHaveAdvanced(key: string, cursor: RepoCursor | undefined): boolean {
		if (!cursor) return true;
		if (cursor.state === "gone") return false;
		if (isKnownEmpty(cursor)) return this.emptyProbeDue(key);

		return !cursor.retryAfter || cursor.retryAfter <= this.now();
	}

	private emptyProbeDue(key: string): boolean {
		const now = this.now().getTime();
		const probedAt = this.emptyProbedAt.get(key);

		if (probedAt !== undefined && now - probedAt < EMPTY_REPROBE_MS) return false;

		this.emptyProbedAt.set(key, now);

		return true;
	}

	private shouldSync(cursor: RepoCursor | undefined, remoteRev: string): boolean {
		if (!cursor) return true;
		if (cursor.state === "gone") return false;
		if (cursor.retryAfter && cursor.retryAfter > this.now()) return false;
		if (cursor.appliedRev === null) return true;

		return cursor.appliedRev < remoteRev;
	}

	private isApplied(key: string, rev: string): boolean {
		const applied = this.appliedRevs.get(key);

		return applied !== undefined && applied >= rev;
	}

	private forgetRepo(space: string, author: string): void {
		const key = encodeKey(space, author);

		this.targets.delete(key);
		this.appliedRevs.delete(key);
		this.advancedAt.delete(key);
		this.emptyProbedAt.delete(key);
		this.cancelChase(key);
	}

	private async loadParkedHosts(): Promise<void> {
		if (!this.options.store.listParkedHosts) return;

		const hosts = await this.options.store.listParkedHosts().catch((error: unknown) => {
			this.log("listParkedHosts.failed", { error });

			return null;
		});

		if (hosts === null) return;

		this.parkedHosts.clear();

		for (const host of hosts) this.parkedHosts.add(host);
	}

	private async hostOf(author: string): Promise<string | null> {
		return this.options.hosts.hostFor(author).catch(() => null);
	}

	private async hostBackoffMs(author: string): Promise<number> {
		const host = await this.hostOf(author);

		return host === null ? 0 : this.hostBackoff.remainingMs(host);
	}

	private async backOffHost(
		key: string,
		space: string,
		author: string,
		delayMs: number,
	): Promise<void> {
		const host = await this.hostOf(author);
		const started = host !== null && this.hostBackoff.hit(host, delayMs);

		this.log(
			"repo.hostRateLimited",
			{ space, author, host, retryInMs: delayMs },
			started ? "warn" : "debug",
		);

		this.requeueAfter(key, delayMs);
	}

	private async onParkedHost(author: string): Promise<boolean> {
		if (this.parkedHosts.size === 0) return false;

		const host = await this.hostOf(author);

		return host !== null && this.parkedHosts.has(host);
	}

	private async parkHost(
		space: string,
		author: string,
		reason: string,
		error: unknown,
	): Promise<void> {
		const host = await this.hostOf(author);

		if (host === null || this.parkedHosts.has(host)) return;

		this.parkedHosts.add(host);

		const lastError = error instanceof Error ? error.message : String(error);

		await this.options.store
			.parkHost?.(host, reason, lastError)
			.catch((cause: unknown) => this.log("parkHost.failed", { host, error: cause }));

		this.log("host.parked", { host, reason, space, author, error });
	}

	private async loadRegistrations(): Promise<void> {
		if (!this.options.store.listRegistrations) return;

		const rows = await this.options.store.listRegistrations().catch((error: unknown) => {
			this.log("listRegistrations.failed", { error });

			return [];
		});

		const recent = this.now().getTime() - (this.options.idle?.idleSweepIntervalMs ?? 0);

		for (const row of rows) {
			this.registrations.set(row.space, {
				expiresAt: row.expiresAt,
				registeredAt: null,
				retryAt: null,
				failures: 0,
				dormant: !(await this.renewable(row.space)),
				released: false,
			});

			if (row.expiresAt.getTime() > recent) this.markActive(row.space);
		}
	}

	private async ensureRegistered(space: string): Promise<boolean> {
		const state = this.trackSpace(space);

		if (state.dormant) return false;
		if (this.registrationDue(state, this.now())) await this.register(space, state);

		return this.registrations.get(space)?.dormant === false;
	}

	private async renewable(space: string): Promise<boolean> {
		return (await this.options.canRenew?.(space)) ?? true;
	}

	private trackSpace(space: string): RegistrationState {
		const existing = this.registrations.get(space);

		if (existing) return existing;

		const fresh: RegistrationState = {
			expiresAt: null,
			registeredAt: null,
			retryAt: null,
			failures: 0,
			dormant: false,
			released: false,
		};

		this.registrations.set(space, fresh);

		return fresh;
	}

	private renewMarginFor(state: RegistrationState): number {
		const configured =
			this.options.registrationRenewMarginMs ??
			Math.max(2 * (this.options.sweepIntervalMs ?? 300_000), DEFAULT_RENEW_MARGIN_MS);

		if (!state.expiresAt || !state.registeredAt) return configured;

		const lifetime = state.expiresAt.getTime() - state.registeredAt.getTime();

		if (lifetime <= 0) return configured;

		return Math.min(configured, lifetime / 2);
	}

	private registrationDue(state: RegistrationState, now: Date): boolean {
		if (state.dormant) return false;
		if (state.retryAt) return state.retryAt <= now;
		if (!state.expiresAt) return true;

		return now.getTime() >= state.expiresAt.getTime() - this.renewMarginFor(state);
	}

	private async renewRegistrations(): Promise<void> {
		if (this.renewing) return;

		this.renewing = true;

		try {
			const now = this.now();

			for (const [space, state] of this.registrations) {
				if (this.paused) break;
				if (!this.registrationDue(state, now)) continue;

				if (this.isIdle(space)) {
					state.released = true;

					continue;
				}

				await this.register(space, state).catch((error: unknown) =>
					this.log("registration.renewFailed", { space, error }),
				);
			}
		} finally {
			this.renewing = false;
		}
	}

	private async park(space: string, error: unknown): Promise<boolean> {
		if (!isMissingDelegation(error)) return false;

		if (await this.orphaned(space)) {
			this.log("space.orphaned", { space });
			await this.dropSpace(space);

			return true;
		}

		const state = this.trackSpace(space);

		if (state.dormant) return true;

		state.dormant = true;
		state.retryAt = null;

		const level = (await this.renewable(space)) ? "warn" : "debug";

		this.log("space.dormant", { space, failures: state.failures }, level);

		return true;
	}

	private async orphaned(space: string): Promise<boolean> {
		if (!this.options.store.isOrphaned) return false;

		return this.options.store.isOrphaned(space).catch((error: unknown) => {
			this.log("isOrphaned.failed", { space, error });

			return false;
		});
	}

	private register(space: string, state: RegistrationState): Promise<void> {
		const pending = this.registering.get(space);

		if (pending) return pending;

		const work = this.reauthorize(space, state).finally(() => this.registering.delete(space));

		this.registering.set(space, work);

		return work;
	}

	private async reauthorize(space: string, state: RegistrationState): Promise<void> {
		const now = this.now();

		if (state.expiresAt && state.expiresAt <= now && !state.released) {
			this.log(
				"registration.lapsed",
				{ space, downMs: now.getTime() - state.expiresAt.getTime() },
				state.registeredAt === null ? "debug" : "warn",
			);
		}

		try {
			const { expiresAt, spaceRev } = await this.options.credentials.reauthorize(space);

			state.expiresAt = expiresAt;
			state.registeredAt = now;
			state.retryAt = null;
			state.failures = 0;
			state.dormant = false;
			state.released = false;

			await this.options.store
				.saveRegistration?.({ space, expiresAt })
				.catch((error: unknown) => this.log("saveRegistration.failed", { space, error }));

			this.log("registration.renewed", { space, expiresAt: expiresAt.toISOString() }, "debug");

			if (spaceRev) this.checkSpaceRev(space, spaceRev);
		} catch (error) {
			if (isSpaceDeleted(error)) {
				await this.dropSpace(space);

				return;
			}

			if (await this.park(space, error)) return;

			state.failures += 1;

			state.retryAt = new Date(
				now.getTime() +
					Math.min(
						REGISTRATION_RETRY_MAX_MS,
						REGISTRATION_RETRY_BASE_MS * 2 ** (state.failures - 1),
					),
			);

			this.log("registration.failed", { space, failures: state.failures, error });
		}
	}

	private checkSpaceRev(space: string, spaceRev: string): void {
		const checkpoint = this.spaceRevs.get(space);

		if (checkpoint === undefined || spaceRev <= checkpoint) return;

		this.log("space.revGap", { space, checkpoint, spaceRev }, "debug");
		void this.catchUp(space);
	}

	private async dropSpace(space: string): Promise<void> {
		this.registrations.delete(space);
		this.spaceRevs.delete(space);
		this.activeAt.delete(space);
		this.sweptAt.delete(space);

		for (const key of [...this.targets.keys()]) {
			if (decodeKey(key).space === space) this.targets.delete(key);
		}

		for (const key of [...this.appliedRevs.keys()]) {
			if (decodeKey(key).space === space) this.appliedRevs.delete(key);
		}

		await this.options.credentials.invalidate(space);
		await this.options.store.dropSpace(space);
		this.emit("spaceDeleted", space);
	}

	private syncOne(key: string): Promise<void> {
		const { space, author } = decodeKey(key);

		return tracer.startActiveSpan(
			"space.syncRepo",
			{ attributes: { "space.uri": space, "repo.did": author } },
			async (span) => {
				try {
					return await this.syncRepo(key, space, author);
				} catch (error) {
					span.setStatus({ code: SpanStatusCode.ERROR });

					throw error;
				} finally {
					span.end();
				}
			},
		);
	}

	get queueStats(): { pending: number; running: number } {
		const { pending, running } = this.queue.stats;

		return { pending, running };
	}

	private async syncRepo(key: string, space: string, author: string): Promise<void> {
		const target = this.targets.get(key);
		const startedAt = Date.now();

		if (target?.rev && this.isApplied(key, target.rev)) {
			this.targets.delete(key);
			this.log("repo.notifySkipped", { space, author, rev: target.rev }, "debug");

			return;
		}

		if (await this.isHosted(space, author)) {
			this.targets.delete(key);
			this.log("repo.hostedSkipped", { space, author }, "debug");

			return;
		}

		if (await this.onParkedHost(author)) {
			this.targets.delete(key);
			this.log("repo.hostParkedSkipped", { space, author }, "debug");

			return;
		}

		if (this.registrations.get(space)?.dormant) {
			this.targets.delete(key);
			this.log("repo.dormantSkipped", { space, author }, "debug");

			return;
		}

		const backedOffMs = await this.hostBackoffMs(author);

		if (backedOffMs > 0) {
			this.log("repo.hostRateLimitedSkipped", { space, author, retryInMs: backedOffMs }, "debug");
			this.requeueAfter(key, backedOffMs);

			return;
		}

		try {
			const outcome = await this.repos.sync(space, author);
			const committedAt = Date.now();

			if (outcome.kind === "gone") {
				this.forgetRepo(space, author);
				this.emit("repoGone", space, author);

				return;
			}

			if (outcome.appliedRev) this.appliedRevs.set(key, outcome.appliedRev);

			if (outcome.kind === "advanced" || outcome.kind === "recovered") {
				this.advancedAt.set(key, committedAt);

				this.emit("changed", {
					...outcome.change,
					timing: this.timingFor(target, startedAt, committedAt),
				});
			}

			this.log(
				"repo.synced",
				{
					space,
					author,
					trigger: target?.trigger ?? "sweep",
					outcome: outcome.kind,
					appliedRev: outcome.appliedRev,
					queueMs: target ? startedAt - target.notifiedAt : null,
					syncMs: committedAt - startedAt,
				},
				"debug",
			);

			this.settleTarget(key, outcome);
		} catch (error) {
			const rateLimitMs = rateLimitDelayMs(error);

			if (rateLimitMs !== null) {
				await this.backOffHost(key, space, author, rateLimitMs);

				return;
			}

			this.targets.delete(key);

			if (await this.park(space, error)) return;

			await this.recordFailure(space, author, error);

			throw error;
		}
	}

	private timingFor(
		target: PendingTarget | undefined,
		startedAt: number,
		committedAt: number,
	): ChangeTiming {
		return {
			trigger: target?.trigger ?? "sweep",
			notifiedAt: target?.notifiedAt ?? null,
			startedAt,
			committedAt,
		};
	}

	private reached(key: string, target: PendingTarget, outcome: SyncedOutcome): boolean {
		if (target.rev) {
			return outcome.appliedRev !== null && outcome.appliedRev >= target.rev;
		}

		if (target.trigger !== "clientHint" || outcome.kind !== "unchanged") return true;

		const advanced = this.advancedAt.get(key);

		return advanced !== undefined && advanced >= target.notifiedAt - HINT_SATISFIED_WINDOW_MS;
	}

	private settleTarget(key: string, outcome: SyncedOutcome): void {
		const target = this.targets.get(key);

		if (!target) return;

		if (this.reached(key, target, outcome)) {
			this.targets.delete(key);

			return;
		}

		const appliedRev = outcome.appliedRev;

		const { space, author } = decodeKey(key);

		target.attempts += 1;

		if (target.attempts >= (this.options.maxChaseAttempts ?? DEFAULT_CHASE_ATTEMPTS)) {
			this.targets.delete(key);
			this.log("repo.chaseExhausted", { space, author, wanted: target.rev, appliedRev });

			return;
		}

		this.log(
			"repo.chasing",
			{ space, author, wanted: target.rev, appliedRev, attempt: target.attempts },
			"debug",
		);

		this.scheduleChase(key, target.attempts);
	}

	private chaseDelays(): readonly number[] {
		return this.options.chaseDelaysMs ?? DEFAULT_CHASE_DELAYS_MS;
	}

	private longestChaseDelay(): number {
		return Math.max(0, ...this.chaseDelays());
	}

	private scheduleChase(key: string, attempt: number): void {
		const delays = this.chaseDelays();

		this.requeueAfter(key, delays[Math.min(attempt, delays.length) - 1] ?? 0);
	}

	private requeueAfter(key: string, delay: number): void {
		this.cancelChase(key);

		const timer = setTimeout(() => {
			this.chaseTimers.delete(key);

			this.queue.push(key, {
				urgent: (this.targets.get(key)?.trigger ?? "sweep") !== "sweep",
			});
		}, delay);

		timer.unref?.();
		this.chaseTimers.set(key, timer);
	}

	private cancelChase(key: string): void {
		const timer = this.chaseTimers.get(key);

		if (timer) clearTimeout(timer);

		this.chaseTimers.delete(key);
	}

	private clearChases(): void {
		for (const timer of this.chaseTimers.values()) clearTimeout(timer);

		this.chaseTimers.clear();
	}

	private async recordFailure(space: string, author: string, error: unknown): Promise<void> {
		const cursor = await this.options.store.loadCursor(space, author);
		const failures = (cursor?.consecutiveFailures ?? 0) + 1;

		await this.options.store.saveCursor({
			space,
			author,
			appliedRev: cursor?.appliedRev ?? null,
			setHashBase64: cursor?.setHashBase64 ?? null,
			state: "error",
			consecutiveFailures: failures,
			retryAfter: new Date(
				this.now().getTime() + backoffFor(failures, this.options.maxBackoffMs ?? 3_600_000),
			),
		});

		const unsupported = signalsSpacesUnsupported(error);
		const incompatibility = hostIncompatibility(error);
		const quiet = unsupported || incompatibility !== null;

		this.log("repo.syncFailed", { space, author, failures, error }, quiet ? "debug" : "warn");

		if (unsupported) this.reportUnsupported(space, author);

		if (incompatibility !== null && failures >= HOST_PARK_FAILURES) {
			await this.parkHost(space, author, incompatibility, error);
		}
	}

	private reportUnsupported(space: string, author: string): void {
		const store = this.options.store;

		if (!store.spacesUnsupported) return;

		void this.options.hosts
			.hostFor(author)
			.then((host) => store.spacesUnsupported?.(space, author, host))
			.catch((error: unknown) => this.log("spacesUnsupported.failed", { space, author, error }));
	}
}
