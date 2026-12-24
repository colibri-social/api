import { REPO_REMOVED_TYPE } from "@colibri-social/space";
import type { EngineContext } from "./engine-context.js";
import { DEFAULT_SWEEP_INTERVAL_MS } from "./engine-options.js";
import type { PendingWrites } from "./pending-writes.js";
import type { KeyedWorkQueue, PushOptions } from "./queue.js";
import type { SpaceRegistrations } from "./registrations.js";
import type { RepoHosts } from "./repo-hosts.js";
import { decodeKey, encodeKey, laterRev, spreadFraction } from "./repo-key.js";
import type { SpaceActivity } from "./space-activity.js";
import type { SpaceRevisions } from "./space-revisions.js";
import { SweepSlots } from "./sweep-slots.js";
import { isSpaceDeleted } from "./sync-errors.js";
import type { SweptRepo } from "./types.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CONCURRENT_SWEEPS = 8;
const SWEEPS_PER_PASS = 4;

const isKnownEmpty = (cursor: SweptRepo) => {
	return cursor.state === "active" && cursor.appliedRev === null && cursor.hasEmptySet;
};

const lastDailyCheck = (key: string, now: number) => {
	const offset = spreadFraction(key) * DAY_MS;

	return now - ((now - offset) % DAY_MS);
};

export type SweeperParts = {
	activity: SpaceActivity;
	hosts: RepoHosts;
	queue: KeyedWorkQueue;
	registrations: SpaceRegistrations;
	revisions: SpaceRevisions;
	writes: PendingWrites;
};

export class SpaceSweeper {
	private readonly emptyCheckedAt = new Map<string, number>();
	private readonly slots: SweepSlots;
	private sweeping = false;

	constructor(
		private readonly context: EngineContext,
		private readonly parts: SweeperParts,
	) {
		this.slots = new SweepSlots(
			MAX_CONCURRENT_SWEEPS,
			(space, options) => this.sweepNow(space, options),
			context.isPaused,
		);
	}

	async sweep(): Promise<void> {
		if (this.sweeping) {
			this.context.log("sweep.skipped", {}, "debug");

			return;
		}

		this.sweeping = true;

		try {
			await this.parts.hosts.load();

			const spaces = await this.context.options.store.listSpaces();

			const queue = spaces.values();

			const work = async (): Promise<void> => {
				for (const { uri } of queue) {
					if (this.context.isPaused()) return;

					await this.sweepIfDue(uri).catch((error: unknown) => {
						this.context.log("sweep.failed", { space: uri, error });
					});
				}
			};

			await Promise.all(Array.from({ length: SWEEPS_PER_PASS }, work));
		} catch (error) {
			this.context.log("sweep.aborted", { error });
		} finally {
			this.sweeping = false;
		}
	}

	sweepSpace(space: string, options: PushOptions = {}): Promise<void> {
		return this.slots.run(space, options);
	}

	private async sweepIfDue(space: string): Promise<void> {
		if (this.parts.registrations.isDormant(space)) return;
		if (!this.parts.activity.sweepDue(space)) return;

		if (!(await this.sweepEligible(space))) {
			this.context.log("sweep.idle", { space }, "debug");

			return;
		}

		try {
			await this.sweepSpace(space);
		} catch (error) {
			if (await this.parts.registrations.park(space, error)) return;

			throw error;
		}
	}

	private async sweepNow(space: string, options: PushOptions): Promise<void> {
		this.parts.activity.markSwept(space);

		if (!(await this.parts.registrations.ensureRegistered(space))) return;

		const cursors = new Map<string, SweptRepo>();

		for (const cursor of await this.context.options.store.listCursors(space)) {
			cursors.set(cursor.author, cursor);

			if (cursor.appliedRev) {
				this.parts.writes.markApplied(encodeKey(space, cursor.author), cursor.appliedRev);
			}
		}

		const seen = new Set<string>();
		const removed = new Set<string>();
		const stale: string[] = [];
		const unlisted: string[] = [];
		const emptyChecks: string[] = [];
		let latest = this.parts.revisions.get(space) ?? null;

		try {
			for await (const entry of this.context.options.client.allWriters(space)) {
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
				await this.context.dropSpace(space);

				return;
			}

			if (await this.parts.registrations.park(space, error)) return;

			throw error;
		}

		const expected = new Set(await this.expectedRepos(space));
		const now = this.context.now().getTime();
		const checkedAt = this.emptyCheckedAt.get(space) ?? now - this.restartLookbackMs();

		const emptyCheckDue = (key: string) => {
			return lastDailyCheck(key, now) > checkedAt;
		};

		for (const repo of expected) {
			if (seen.has(repo) || removed.has(repo)) continue;

			const key = encodeKey(space, repo);
			const cursor = cursors.get(repo);

			if (!this.mayHaveAdvanced(cursor)) continue;

			if (!cursor || !isKnownEmpty(cursor)) {
				unlisted.push(key);
			} else if (emptyCheckDue(key)) {
				emptyChecks.push(key);
			}
		}

		const hosted = await this.hostedAuthors(space, [...new Set([...seen, ...cursors.keys()])]);

		for (const [author, cursor] of cursors) {
			if (seen.has(author) || hosted.has(author)) continue;

			const kept = expected.has(author) || cursor.state === "gone";

			if (kept && !removed.has(author)) continue;

			await this.context.removeRepo(space, author);
		}

		if (latest) this.parts.revisions.set(space, latest);

		const isRemote = (key: string) => {
			return !hosted.has(decodeKey(key).author);
		};

		this.parts.queue.pushAll(stale.filter(isRemote), options);
		this.parts.queue.pushAll(unlisted.filter(isRemote));
		this.parts.queue.pushAllInBackground(emptyChecks.filter(isRemote));
		this.emptyCheckedAt.set(space, now);
	}

	forgetSpace(space: string): void {
		this.emptyCheckedAt.delete(space);
	}

	private restartLookbackMs(): number {
		const { idle, sweepIntervalMs } = this.context.options;

		return idle?.idleSweepIntervalMs ?? sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;
	}

	private async hostedAuthors(space: string, authors: string[]): Promise<Set<string>> {
		if (!this.context.options.store.hostedAuthors || authors.length === 0) return new Set();

		const hosted = await this.context.options.store
			.hostedAuthors(space, authors)
			.catch((error: unknown) => {
				this.context.log("hostedAuthors.failed", { space, error });

				return authors;
			});

		return new Set(hosted);
	}

	private async sweepEligible(space: string): Promise<boolean> {
		if (!this.context.options.store.sweepEligible) return true;

		return this.context.options.store.sweepEligible(space).catch((error: unknown) => {
			this.context.log("sweepEligible.failed", { space, error });

			return true;
		});
	}

	private async expectedRepos(space: string): Promise<string[]> {
		if (!this.context.options.store.expectedRepos) return [];

		return this.context.options.store.expectedRepos(space).catch((error: unknown) => {
			this.context.log("expectedRepos.failed", { space, error });

			return [];
		});
	}

	private mayHaveAdvanced(cursor: SweptRepo | undefined): boolean {
		if (!cursor) return true;
		if (cursor.state === "gone") return false;

		return !cursor.retryAfter || cursor.retryAfter <= this.context.now();
	}

	private shouldSync(cursor: SweptRepo | undefined, remoteRev: string): boolean {
		if (!cursor) return true;
		if (cursor.state === "gone") return false;
		if (cursor.retryAfter && cursor.retryAfter > this.context.now()) return false;
		if (cursor.appliedRev === null) return true;

		return cursor.appliedRev < remoteRev;
	}
}
