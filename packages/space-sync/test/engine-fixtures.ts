import {
	emptySetHash,
	REPO_REMOVED_TYPE,
	REPO_WRITE_TYPE,
	setHashToBase64,
} from "@colibri-social/space";
import { vi } from "vitest";
import { SpaceSyncEngine } from "../src/engine.js";
import type { SyncEngineOptions } from "../src/engine-options.js";
import type { RepoSyncOutcome } from "../src/repo-sync.js";
import type { RepoCursor, SweptRepo, SyncStore } from "../src/types.js";

export const SPACE = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkchan";
export const AUTHORITY = "did:plc:community";
export const ALICE = "did:plc:alice";
export const BOB = "did:plc:bob";

const EMPTY_SET_HASH = setHashToBase64(emptySetHash());

const sweptRepos = (cursors: Iterable<RepoCursor>): SweptRepo[] => {
	return [...cursors].map((cursor) => ({
		author: cursor.author,
		appliedRev: cursor.appliedRev,
		state: cursor.state,
		retryAfter: cursor.retryAfter,
		hasEmptySet: cursor.setHashBase64 === EMPTY_SET_HASH,
	}));
};

type Remote = { did: string; rev: string; spaceRev?: string; removed?: boolean };

export const cursor = (
	author: string,
	appliedRev: string | null,
	overrides: Partial<RepoCursor> = {},
): RepoCursor => {
	return {
		space: SPACE,
		author,
		appliedRev,
		setHashBase64: "state",
		state: "active",
		consecutiveFailures: 0,
		retryAfter: null,
		...overrides,
	};
};

export const state = {
	cursors: new Map<string, RepoCursor>(),
	dropped: [] as string[],
	droppedSpaces: [] as string[],
	dropSpaceFails: false,
	orphaned: false,
};

export const store = (expected?: string[]): SyncStore => {
	return {
		listSpaces: async () => [{ uri: SPACE, authority: AUTHORITY }],
		isOrphaned: async () => state.orphaned,
		listCursors: async () => sweptRepos(state.cursors.values()),
		...(expected ? { expectedRepos: async () => expected } : {}),
		loadCursor: async (_space, author) => state.cursors.get(author) ?? null,
		saveCursor: async (next) => void state.cursors.set(next.author, next),
		commit: async () => undefined,
		replace: async () => [],
		dropRepo: async (_space, author) => {
			state.dropped.push(author);
			state.cursors.delete(author);
		},
		dropSpace: async (space) => {
			if (state.dropSpaceFails) throw new Error("the database is on fire");

			state.droppedSpaces.push(space);
		},
	};
};

const client = (remotes: Remote[], options: { listThrows?: unknown } = {}) => {
	return {
		allWriters: vi.fn(async function* (_space: string, since?: string) {
			if (options.listThrows) throw options.listThrows;

			for (const [index, remote] of remotes.entries()) {
				const spaceRev = remote.spaceRev ?? `3s${index}`;

				if (since !== undefined && spaceRev <= since) continue;

				yield remote.removed
					? { $type: REPO_REMOVED_TYPE, repo: remote.did, spaceRev }
					: {
							$type: REPO_WRITE_TYPE,
							repo: remote.did,
							repoRev: remote.rev,
							data: new Uint8Array(),
							spaceRev,
						};
			}
		}),
	};
};

type Authorization = { expiresAt: Date; spaceRev?: string | null };

const authorizer = () => {
	return {
		invalidate: async () => undefined,
		reauthorize: vi.fn(
			async (_space: string): Promise<Authorization> => ({
				expiresAt: new Date(Date.now() + 3_600_000),
				spaceRev: null,
			}),
		),
	};
};

const isOutcome = (value: unknown): value is RepoSyncOutcome => {
	return typeof value === "object" && value !== null && "kind" in value;
};

export const engineFor = (
	remotes: Remote[],
	sync: (space: string, author: string) => Promise<unknown>,
	options: {
		listThrows?: unknown;
		now?: () => Date;
		expected?: string[];
		engine?: Partial<SyncEngineOptions>;
	} = {},
) => {
	const spaceClient = client(remotes, options);
	const credentials = authorizer();

	const engine = new SpaceSyncEngine({
		repos: {
			sync: async (space: string, author: string) => {
				const outcome = await sync(space, author);

				return isOutcome(outcome) ? outcome : { kind: "unchanged" as const, appliedRev: null };
			},
		},
		client: spaceClient as never,
		credentials: credentials as never,
		store: store(options.expected),
		hosts: { hostFor: async () => "https://pds.test" },
		keys: { kemKeyFor: async () => "did:key:z" },
		concurrency: 4,
		chaseDelaysMs: [0],
		...(options.now ? { now: options.now } : {}),
		...(options.engine ?? {}),
	});

	return { engine, spaceClient, credentials };
};

export const resetState = () => {
	state.cursors = new Map();
	state.dropped = [];
	state.droppedSpaces = [];
	state.dropSpaceFails = false;
	state.orphaned = false;
};

export const settle = () => {
	return new Promise((resolve) => setTimeout(resolve, 0));
};

export const deferred = () => {
	let resolve: () => void = () => {
		return undefined;
	};

	const promise = new Promise<void>((done) => {
		resolve = done;
	});

	return { promise, resolve };
};

export const advanced = (appliedRev: string | null): RepoSyncOutcome => {
	return {
		kind: "advanced",
		change: { space: SPACE, author: ALICE, puts: [], deletes: [] },
		appliedRev,
	};
};
