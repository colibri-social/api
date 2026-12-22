import { emptySetHash, REPO_REMOVED_TYPE, setHashToBase64 } from "@colibri-social/space";
import type { EngineContext } from "./engine-context.js";
import type { PendingWrites } from "./pending-writes.js";
import type { KeyedWorkQueue, PushOptions } from "./queue.js";
import type { SpaceRegistrations } from "./registrations.js";
import type { RepoHosts } from "./repo-hosts.js";
import { decodeKey, encodeKey, laterRev } from "./repo-key.js";
import type { SpaceActivity } from "./space-activity.js";
import type { SpaceRevisions } from "./space-revisions.js";
import { isSpaceDeleted } from "./sync-errors.js";
import type { RepoCursor } from "./types.js";

const EMPTY_REPROBE_MS = 60 * 60 * 1000;
const EMPTY_SET_HASH = setHashToBase64(emptySetHash());

const isKnownEmpty = (cursor: RepoCursor) => {
	return (
		cursor.state === "active" &&
		cursor.appliedRev === null &&
		cursor.setHashBase64 === EMPTY_SET_HASH
	);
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
	private readonly emptyProbedAt = new Map<string, number>();
	private sweeping = false;

	constructor(
		private readonly context: EngineContext,
		private readonly parts: SweeperParts,
	) {}

	async sweep(): Promise<void> {
		if (this.sweeping) {
			this.context.log("sweep.skipped", {}, "debug");

			return;
		}

		this.sweeping = true;

		try {
			await this.parts.hosts.load();

			const spaces = await this.context.options.store.listSpaces();

			for (const space of spaces) {
				if (this.context.isPaused()) break;
				if (this.parts.registrations.isDormant(space.uri)) continue;
				if (!this.parts.activity.sweepDue(space.uri)) continue;

				if (!(await this.sweepEligible(space.uri))) {
					this.context.log("sweep.idle", { space: space.uri }, "debug");

					continue;
				}

				await this.sweepSpace(space.uri).catch(async (error) => {
					if (await this.parts.registrations.park(space.uri, error)) return;

					this.context.log("sweep.failed", { space: space.uri, error });
				});
			}
		} catch (error) {
			this.context.log("sweep.aborted", { error });
		} finally {
			this.sweeping = false;
		}
	}

	async sweepSpace(space: string, options: PushOptions = {}): Promise<void> {
		this.parts.activity.markSwept(space);

		if (!(await this.parts.registrations.ensureRegistered(space))) return;

		const cursors = new Map<string, RepoCursor>();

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

		for (const repo of expected) {
			if (seen.has(repo) || removed.has(repo)) continue;
			if (!this.mayHaveAdvanced(encodeKey(space, repo), cursors.get(repo))) continue;

			unlisted.push(encodeKey(space, repo));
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
	}

	forgetRepo(key: string): void {
		this.emptyProbedAt.delete(key);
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

	private mayHaveAdvanced(key: string, cursor: RepoCursor | undefined): boolean {
		if (!cursor) return true;
		if (cursor.state === "gone") return false;
		if (isKnownEmpty(cursor)) return this.emptyProbeDue(key);

		return !cursor.retryAfter || cursor.retryAfter <= this.context.now();
	}

	private emptyProbeDue(key: string): boolean {
		const now = this.context.now().getTime();
		const probedAt = this.emptyProbedAt.get(key);

		if (probedAt !== undefined && now - probedAt < EMPTY_REPROBE_MS) return false;

		this.emptyProbedAt.set(key, now);

		return true;
	}

	private shouldSync(cursor: RepoCursor | undefined, remoteRev: string): boolean {
		if (!cursor) return true;
		if (cursor.state === "gone") return false;
		if (cursor.retryAfter && cursor.retryAfter > this.context.now()) return false;
		if (cursor.appliedRev === null) return true;

		return cursor.appliedRev < remoteRev;
	}
}
