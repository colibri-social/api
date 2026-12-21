import {
	emptySetHash,
	REPO_REMOVED_TYPE,
	REPO_WRITE_TYPE,
	SpaceCredentialError,
	setHashToBase64,
	XrpcError,
} from "@colibri-social/space";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PENDING_WRITE_TTL_MS, SpaceSyncEngine, type SyncEngineOptions } from "./engine.js";
import type { RepoSyncOutcome } from "./repo-sync.js";
import type { ChangeTiming, RepoCursor, SyncStore } from "./types.js";

const SPACE = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkchan";
const AUTHORITY = "did:plc:community";
const ALICE = "did:plc:alice";
const BOB = "did:plc:bob";

type Remote = { did: string; rev: string; spaceRev?: string; removed?: boolean };

const cursor = (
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

let cursors: Map<string, RepoCursor>;
let dropped: string[];
let droppedSpaces: string[];
let dropSpaceFails: boolean;
let orphaned: boolean;

const store = (expected?: string[]): SyncStore => {
	return {
		listSpaces: async () => [{ uri: SPACE, authority: AUTHORITY }],
		isOrphaned: async () => orphaned,
		listCursors: async () => [...cursors.values()],
		...(expected ? { expectedRepos: async () => expected } : {}),
		loadCursor: async (_space, author) => cursors.get(author) ?? null,
		saveCursor: async (next) => void cursors.set(next.author, next),
		commit: async () => undefined,
		replace: async () => [],
		dropRepo: async (_space, author) => {
			dropped.push(author);
			cursors.delete(author);
		},
		dropSpace: async (space) => {
			if (dropSpaceFails) throw new Error("the database is on fire");

			droppedSpaces.push(space);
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

const engineFor = (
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

beforeEach(() => {
	cursors = new Map();
	dropped = [];
	droppedSpaces = [];
	dropSpaceFails = false;
	orphaned = false;
});

describe("sweeping a space", () => {
	it("pulls a repo it has never seen", async () => {
		const pulled: string[] = [];

		const { engine } = engineFor([{ did: ALICE, rev: "3b" }], async (_space, author) => {
			pulled.push(author);
		});

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([ALICE]);
	});

	it("pulls an urgent sweep ahead of a waiting sweep backlog", async () => {
		const other = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkother";
		const pulled: string[] = [];

		let release: () => void = () => {
			return undefined;
		};

		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});

		const { engine } = engineFor(
			[
				{ did: ALICE, rev: "3b" },
				{ did: BOB, rev: "3b" },
			],
			async (space, author) => {
				pulled.push(`${space === other ? "other" : "space"}:${author}`);

				if (pulled.length === 1) await gate;
			},
			{ engine: { concurrency: 1 } },
		);

		await engine.sweepSpace(SPACE);
		await engine.sweepSpace(other, { urgent: true });
		release();
		await engine.drain();

		expect(pulled).toEqual([`space:${ALICE}`, `other:${ALICE}`, `other:${BOB}`, `space:${BOB}`]);
	});

	it("pulls a repo whose revision moved past ours", async () => {
		cursors.set(ALICE, cursor(ALICE, "3a"));

		const pulled: string[] = [];

		const { engine } = engineFor([{ did: ALICE, rev: "3b" }], async (_space, author) => {
			pulled.push(author);
		});

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([ALICE]);
	});

	it("leaves a repo alone when its revision has not moved", async () => {
		cursors.set(ALICE, cursor(ALICE, "3b"));

		const pulled: string[] = [];

		const { engine } = engineFor([{ did: ALICE, rev: "3b" }], async (_space, author) => {
			pulled.push(author);
		});

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([]);
	});

	it("holds off on a repo that is backing off after a failure", async () => {
		const now = new Date("2026-08-23T00:00:00.000Z");

		cursors.set(
			ALICE,
			cursor(ALICE, "3a", {
				state: "error",
				consecutiveFailures: 3,
				retryAfter: new Date(now.getTime() + 60_000),
			}),
		);

		const pulled: string[] = [];

		const { engine } = engineFor(
			[{ did: ALICE, rev: "3b" }],
			async (_space, author) => void pulled.push(author),
			{ now: () => now },
		);

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([]);
	});

	it("picks a backed-off repo up again once its retry time passes", async () => {
		const now = new Date("2026-08-23T00:00:00.000Z");

		cursors.set(
			ALICE,
			cursor(ALICE, "3a", {
				state: "error",
				consecutiveFailures: 3,
				retryAfter: new Date(now.getTime() - 1_000),
			}),
		);

		const pulled: string[] = [];

		const { engine } = engineFor(
			[{ did: ALICE, rev: "3b" }],
			async (_space, author) => void pulled.push(author),
			{ now: () => now },
		);

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([ALICE]);
	});

	it("drops a repo the authority no longer lists", async () => {
		cursors.set(BOB, cursor(BOB, "3a"));

		const { engine } = engineFor([{ did: ALICE, rev: "3b" }], async () => undefined);

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(dropped).toEqual([BOB]);
	});

	it("pulls a repo the space expects even when the authority does not list it", async () => {
		const pulled: string[] = [];

		const { engine } = engineFor([], async (_space, author) => void pulled.push(author), {
			expected: [AUTHORITY, ALICE],
		});

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled.sort()).toEqual([ALICE, AUTHORITY].sort());
	});

	it("keeps pulling an expected repo after its first sync, since no revision is reported", async () => {
		cursors.set(ALICE, cursor(ALICE, "3a"));

		const pulled: string[] = [];

		const { engine } = engineFor([], async (_space, author) => void pulled.push(author), {
			expected: [ALICE],
		});

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([ALICE]);
	});

	it("does not drop an expected repo the authority leaves out of its writer set", async () => {
		cursors.set(ALICE, cursor(ALICE, "3a"));

		const { engine } = engineFor([], async () => undefined, { expected: [ALICE] });

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(dropped).toEqual([]);
	});

	it("still drops a repo that is neither listed nor expected", async () => {
		cursors.set(BOB, cursor(BOB, "3a"));

		const { engine } = engineFor([], async () => undefined, { expected: [ALICE] });

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(dropped).toEqual([BOB]);
	});

	it("leaves an expected repo alone while it is backing off", async () => {
		const now = new Date("2026-08-23T00:00:00.000Z");

		cursors.set(
			ALICE,
			cursor(ALICE, "3a", {
				state: "error",
				consecutiveFailures: 3,
				retryAfter: new Date(now.getTime() + 60_000),
			}),
		);

		const pulled: string[] = [];

		const { engine } = engineFor([], async (_space, author) => void pulled.push(author), {
			expected: [ALICE],
			now: () => now,
		});

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([]);
		expect(dropped).toEqual([]);
	});

	it("probes an expected repo with nothing in it at most once an hour", async () => {
		let now = new Date("2026-12-01T12:00:00.000Z");

		cursors.set(ALICE, cursor(ALICE, null, { setHashBase64: setHashToBase64(emptySetHash()) }));

		const pulled: string[] = [];

		const { engine } = engineFor([], async (_space, author) => void pulled.push(author), {
			expected: [ALICE],
			now: () => now,
		});

		await engine.sweepSpace(SPACE);
		await engine.drain();

		now = new Date(now.getTime() + 5 * 60 * 1000);

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([ALICE]);

		now = new Date(now.getTime() + 60 * 60 * 1000);

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([ALICE, ALICE]);
	});

	it("still syncs a listed writer whose last probe found nothing", async () => {
		cursors.set(ALICE, cursor(ALICE, null, { setHashBase64: setHashToBase64(emptySetHash()) }));

		const pulled: string[] = [];

		const { engine } = engineFor(
			[{ did: ALICE, rev: "3a" }],
			async (_space, author) => void pulled.push(author),
			{ expected: [ALICE] },
		);

		await engine.sweepSpace(SPACE);
		await engine.drain();
		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([ALICE, ALICE]);
	});

	it("authorizes with a notify registration, and only once while it holds", async () => {
		const { engine, credentials } = engineFor([], async () => undefined);

		await engine.sweepSpace(SPACE);
		await engine.sweepSpace(SPACE);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);
		expect(credentials.reauthorize).toHaveBeenCalledWith(SPACE);
	});

	it("drops the whole space when the authority says it is gone", async () => {
		const { engine } = engineFor([], async () => undefined, {
			listThrows: new SpaceCredentialError(SPACE, "spaceDeleted", "gone"),
		});

		await engine.sweepSpace(SPACE);

		expect(droppedSpaces).toEqual([SPACE]);
	});

	it("lets an outage surface rather than treating it as a deletion", async () => {
		const { engine } = engineFor([], async () => undefined, {
			listThrows: new SpaceCredentialError(SPACE, "upstream", "bad gateway"),
		});

		await expect(engine.sweepSpace(SPACE)).rejects.toBeInstanceOf(SpaceCredentialError);
		expect(droppedSpaces).toEqual([]);
	});
});

describe("write notifications", () => {
	it("pulls immediately rather than waiting for the next sweep", async () => {
		const pulled: string[] = [];
		const { engine } = engineFor([], async (_space, author) => void pulled.push(author));

		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		expect(pulled).toEqual([ALICE]);
	});

	it("pulls a notified repo ahead of sweep work already waiting", async () => {
		const pulled: string[] = [];
		const CAROL = "did:plc:carol";
		const DAVE = "did:plc:dave";

		let release: () => void = () => {
			return undefined;
		};

		const held = new Promise<void>((resolve) => {
			release = resolve;
		});

		const { engine } = engineFor(
			[],
			async (_space, author) => {
				pulled.push(author);

				if (author === ALICE) await held;
			},
			{
				expected: [ALICE, BOB, CAROL],
				engine: { concurrency: 1 },
			},
		);

		await engine.sweepSpace(SPACE);
		engine.notifyWrite(SPACE, DAVE);
		release();
		await engine.drain();

		expect(pulled).toEqual([ALICE, DAVE, BOB, CAROL]);
	});

	it("collapses repeated notifications for the same repo into one pull", async () => {
		let running = 0;
		let overlapped = false;

		const { engine } = engineFor([], async () => {
			running += 1;

			if (running > 1) overlapped = true;

			await new Promise((resolve) => setTimeout(resolve, 5));
			running -= 1;
		});

		engine.notifyWrite(SPACE, ALICE);
		engine.notifyWrite(SPACE, ALICE);
		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		expect(overlapped).toBe(false);
	});

	it("records a failure with a retry time instead of losing it", async () => {
		const now = new Date("2026-08-23T00:00:00.000Z");

		const { engine } = engineFor(
			[],
			async () => {
				throw new Error("upstream exploded");
			},
			{ now: () => now },
		);

		const failures: unknown[] = [];

		engine.on("failed", (_space, _author, error) => failures.push(error));

		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		expect(failures).toHaveLength(1);

		const recorded = cursors.get(ALICE);

		expect(recorded?.state).toBe("error");
		expect(recorded?.consecutiveFailures).toBe(1);
		expect(recorded?.retryAfter?.getTime()).toBeGreaterThan(now.getTime());
	});

	it("backs off further each time a repo keeps failing", async () => {
		const now = new Date("2026-08-23T00:00:00.000Z");

		const { engine } = engineFor(
			[],
			async () => {
				throw new Error("still broken");
			},
			{ now: () => now },
		);

		engine.on("failed", () => undefined);

		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		const first = cursors.get(ALICE)?.retryAfter?.getTime() ?? 0;

		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		const second = cursors.get(ALICE)?.retryAfter?.getTime() ?? 0;

		expect(cursors.get(ALICE)?.consecutiveFailures).toBe(2);
		expect(second).toBeGreaterThan(first);
	});

	it("logs quietly when the member's host has no spaces support", async () => {
		const logged: Array<{ event: string; level: string }> = [];

		const { engine } = engineFor(
			[],
			async () => {
				throw new XrpcError(
					400,
					"InvalidToken",
					"Unsupported authorization type: Atproto-Space",
					"com.atproto.space.getRepo",
				);
			},
			{
				engine: { log: (event, _detail, level = "warn") => void logged.push({ event, level }) },
			},
		);

		engine.on("failed", () => undefined);

		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		expect(logged).toContainEqual({ event: "repo.syncFailed", level: "debug" });
		expect(cursors.get(ALICE)?.consecutiveFailures).toBe(1);
	});

	it("still warns about other sync failures", async () => {
		const logged: Array<{ event: string; level: string }> = [];

		const { engine } = engineFor(
			[],
			async () => {
				throw new XrpcError(502, "UpstreamFailure", "bad gateway", "com.atproto.space.getRepo");
			},
			{
				engine: { log: (event, _detail, level = "warn") => void logged.push({ event, level }) },
			},
		);

		engine.on("failed", () => undefined);

		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		expect(logged).toContainEqual({ event: "repo.syncFailed", level: "warn" });
	});
});

const settle = () => {
	return new Promise((resolve) => setTimeout(resolve, 0));
};

const deferred = () => {
	let resolve: () => void = () => {
		return undefined;
	};

	const promise = new Promise<void>((done) => {
		resolve = done;
	});

	return { promise, resolve };
};

const advanced = (appliedRev: string | null): RepoSyncOutcome => {
	return {
		kind: "advanced",
		change: { space: SPACE, author: ALICE, puts: [], deletes: [] },
		appliedRev,
	};
};

describe("chasing a notified revision", () => {
	it("pulls again when a write lands while a pull is already running", async () => {
		let pulls = 0;
		const gate = deferred();

		const { engine } = engineFor([], async () => {
			pulls += 1;

			if (pulls === 1) await gate.promise;
		});

		engine.notifyWrite(SPACE, ALICE);
		await settle();
		engine.notifyWrite(SPACE, ALICE);
		gate.resolve();
		await engine.drain();

		expect(pulls).toBe(2);
	});

	it("keeps pulling until the applied revision reaches the notified one", async () => {
		let pulls = 0;

		const { engine } = engineFor([], async () => {
			pulls += 1;

			return advanced(pulls === 1 ? "3l0" : "3l9");
		});

		engine.notifyWrite(SPACE, ALICE, { rev: "3l9" });
		await engine.drain();

		expect(pulls).toBe(2);
	});

	it("gives up chasing after the attempt cap", async () => {
		let pulls = 0;
		const events: string[] = [];

		const { engine } = engineFor(
			[],
			async () => {
				pulls += 1;

				return advanced("3l0");
			},
			{ engine: { maxChaseAttempts: 2, log: (event) => void events.push(event) } },
		);

		engine.notifyWrite(SPACE, ALICE, { rev: "3l9" });
		await engine.drain();

		expect(pulls).toBe(2);
		expect(events).toContain("repo.chaseExhausted");
	});

	it("waits before each chase attempt", async () => {
		vi.useFakeTimers();

		let pulls = 0;

		const { engine } = engineFor(
			[],
			async () => {
				pulls += 1;

				return advanced(pulls === 1 ? "3l0" : "3l9");
			},
			{ engine: { chaseDelaysMs: [250] } },
		);

		engine.notifyWrite(SPACE, ALICE, { rev: "3l9" });
		await vi.advanceTimersByTimeAsync(200);

		expect(pulls).toBe(1);

		await vi.advanceTimersByTimeAsync(100);

		expect(pulls).toBe(2);

		vi.useRealTimers();
	});

	it("pulls again when a client hint finds nothing new", async () => {
		let pulls = 0;

		const { engine } = engineFor([], async () => {
			pulls += 1;

			return pulls === 1 ? { kind: "unchanged", appliedRev: "3l0" } : advanced("3l1");
		});

		engine.notifyWrite(SPACE, ALICE, { trigger: "clientHint" });
		await engine.drain();

		expect(pulls).toBe(2);
	});

	it("stops chasing a client hint after the attempt cap", async () => {
		let pulls = 0;
		const events: string[] = [];

		const { engine } = engineFor(
			[],
			async () => {
				pulls += 1;

				return { kind: "unchanged", appliedRev: "3l0" };
			},
			{ engine: { log: (event) => void events.push(event) } },
		);

		engine.notifyWrite(SPACE, ALICE, { trigger: "clientHint" });
		await engine.drain();

		expect(pulls).toBe(3);
		expect(events).toContain("repo.chaseExhausted");
	});

	it("accepts a client hint once the PDS notification already pulled the write", async () => {
		let pulls = 0;

		const { engine } = engineFor([], async () => {
			pulls += 1;

			return pulls === 1 ? advanced("3l1") : { kind: "unchanged", appliedRev: "3l1" };
		});

		engine.notifyWrite(SPACE, ALICE, { rev: "3l1" });
		await engine.drain();

		engine.notifyWrite(SPACE, ALICE, {
			trigger: "clientHint",
			notifiedAt: Date.now(),
		});

		await engine.drain();

		expect(pulls).toBe(2);
	});

	it("skips a notification for a revision that is already applied", async () => {
		let pulls = 0;

		const { engine } = engineFor([], async () => {
			pulls += 1;

			return advanced("3l5");
		});

		engine.notifyWrite(SPACE, ALICE, { rev: "3l5" });
		await engine.drain();
		engine.notifyWrite(SPACE, ALICE, { rev: "3l5" });
		await engine.drain();

		expect(pulls).toBe(1);
	});

	it("attaches the trigger and notification time to the change it emits", async () => {
		const { engine } = engineFor([], async () => advanced("3l1"));
		const timings: Array<ChangeTiming | undefined> = [];

		engine.on("changed", (change) => void timings.push(change.timing));

		engine.notifyWrite(SPACE, ALICE, {
			rev: "3l1",
			trigger: "clientHint",
			notifiedAt: 1_000,
		});

		await engine.drain();

		expect(timings[0]?.trigger).toBe("clientHint");
		expect(timings[0]?.notifiedAt).toBe(1_000);
		expect(timings[0]?.committedAt).toBeGreaterThanOrEqual(timings[0]?.startedAt ?? 0);
	});
});

describe("notify registrations", () => {
	it("renews on its own schedule before the registration lapses", async () => {
		vi.useFakeTimers();

		let clock = new Date("2026-08-23T00:00:00.000Z").getTime();

		const { engine, credentials } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: { registrationRenewMarginMs: 60_000 },
		});

		credentials.reauthorize.mockImplementation(async () => ({
			expiresAt: new Date(clock + 120_000),
		}));

		await engine.start();
		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);

		clock += 70_000;
		await vi.advanceTimersByTimeAsync(30_000);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(2);
		await engine.stop();
		vi.useRealTimers();
	});

	it("retries a failed registration within seconds instead of waiting for a sweep", async () => {
		vi.useFakeTimers();

		let clock = new Date("2026-08-23T00:00:00.000Z").getTime();
		const events: string[] = [];

		const { engine, credentials } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: { log: (event) => void events.push(event) },
		});

		credentials.reauthorize.mockRejectedValueOnce(new Error("host refused"));

		await engine.start();
		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);
		expect(events).toContain("registration.failed");

		clock += 10_000;
		await vi.advanceTimersByTimeAsync(30_000);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(2);
		await engine.stop();
		vi.useRealTimers();
	});

	it("says so when it finds a registration that already expired", async () => {
		vi.useFakeTimers();

		let clock = new Date("2026-08-23T00:00:00.000Z").getTime();
		const events: string[] = [];

		const { engine, credentials } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: { log: (event) => void events.push(event) },
		});

		credentials.reauthorize.mockImplementation(async () => ({
			expiresAt: new Date(clock + 60_000),
		}));

		await engine.start();
		clock += 120_000;
		await vi.advanceTimersByTimeAsync(30_000);

		expect(events).toContain("registration.lapsed");
		await engine.stop();
		vi.useRealTimers();
	});

	it("logs registrations that lapsed before this start at debug only", async () => {
		const logged: Array<{ event: string; level: string }> = [];
		const clock = new Date("2026-08-23T00:00:00.000Z").getTime();

		const { engine } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: {
				store: {
					...store(),
					listRegistrations: async () => [{ space: SPACE, expiresAt: new Date(clock - 3_600_000) }],
				},
				log: (event, _detail, level = "warn") => void logged.push({ event, level }),
			},
		});

		await engine.start();
		await engine.stop();

		expect(logged).toContainEqual({ event: "registration.lapsed", level: "debug" });
		expect(logged).not.toContainEqual({ event: "registration.lapsed", level: "warn" });
	});

	it("renews registrations while the first sweep after a start is still running", async () => {
		vi.useFakeTimers();

		let clock = new Date("2026-08-23T00:00:00.000Z").getTime();

		let release: () => void = () => {
			return undefined;
		};

		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});

		const { engine, credentials, spaceClient } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: { registrationRenewMarginMs: 60_000 },
		});

		credentials.reauthorize.mockImplementation(async () => ({
			expiresAt: new Date(clock + 120_000),
		}));

		spaceClient.allWriters.mockImplementation(async function* () {
			await gate;
			yield* [];
		});

		const started = engine.start();

		await vi.advanceTimersByTimeAsync(0);
		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);

		clock += 70_000;
		await vi.advanceTimersByTimeAsync(30_000);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(2);

		release();
		await started;
		await engine.stop();
		vi.useRealTimers();
	});

	it("stops renewing a space that was deleted", async () => {
		vi.useFakeTimers();

		let clock = new Date("2026-08-23T00:00:00.000Z").getTime();

		const { engine, credentials } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: { registrationRenewMarginMs: 60_000 },
		});

		credentials.reauthorize.mockImplementation(async () => ({
			expiresAt: new Date(clock + 120_000),
		}));

		await engine.start();
		engine.notifySpaceDeleted(SPACE);
		await vi.advanceTimersByTimeAsync(0);

		clock += 70_000;
		await vi.advanceTimersByTimeAsync(30_000);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);
		await engine.stop();
		vi.useRealTimers();
	});

	it("keeps running when dropping a deleted space fails", async () => {
		const logged: Array<{ event: string }> = [];

		const { engine } = engineFor([], async () => undefined, {
			engine: { log: (event: string) => void logged.push({ event }) },
		});

		dropSpaceFails = true;

		engine.notifySpaceDeleted(SPACE);

		await vi.waitFor(() =>
			expect(logged.map((entry) => entry.event)).toContain("dropSpace.failed"),
		);

		expect(droppedSpaces).toEqual([]);
	});
});

describe("sweeping", () => {
	it("refuses to start a second sweep while one is running", async () => {
		const { engine, spaceClient } = engineFor([], async () => undefined);
		let listings = 0;
		const original = spaceClient.allWriters;

		spaceClient.allWriters = vi.fn(async function* (space: string, since?: string) {
			listings += 1;
			await new Promise((resolve) => setTimeout(resolve, 10));
			yield* original(space, since);
		});

		await Promise.all([engine.sweep(), engine.sweep()]);

		expect(listings).toBe(1);
	});
});

describe("spaces the appview cannot mint a credential for", () => {
	const noToken = () => {
		return new SpaceCredentialError(SPACE, "noDelegationToken", "no session can mint a token");
	};

	it("parks the space instead of retrying every minute", async () => {
		vi.useFakeTimers();

		let clock = new Date("2026-08-23T00:00:00.000Z").getTime();
		const events: string[] = [];

		const { engine, credentials } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: { log: (event) => void events.push(event) },
		});

		credentials.reauthorize.mockRejectedValue(noToken());

		await engine.start();
		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);
		expect(events).toContain("space.dormant");
		expect(events).not.toContain("registration.failed");

		clock += 600_000;
		await vi.advanceTimersByTimeAsync(300_000);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);
		await engine.stop();
		vi.useRealTimers();
	});

	it("parks the space when a repo sync finds no token, then skips its repos", async () => {
		const logged: Array<{ event: string; level: string }> = [];
		let syncs = 0;

		const { engine } = engineFor(
			[],
			async () => {
				syncs += 1;

				throw noToken();
			},
			{
				engine: {
					canRenew: async () => false,
					log: (event, _detail, level = "warn") => void logged.push({ event, level }),
				},
			},
		);

		engine.on("failed", () => undefined);

		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();
		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		expect(syncs).toBe(1);
		expect(logged).toContainEqual({ event: "space.dormant", level: "debug" });
		expect(logged).toContainEqual({ event: "repo.dormantSkipped", level: "debug" });
		expect(logged.filter((entry) => entry.level === "warn")).toEqual([]);
	});

	it("leaves a parked space out of the sweep", async () => {
		const { engine, spaceClient, credentials } = engineFor(
			[{ did: ALICE, rev: "3b" }],
			async () => undefined,
		);

		credentials.reauthorize.mockRejectedValue(noToken());

		let listings = 0;
		const original = spaceClient.allWriters;

		spaceClient.allWriters = vi.fn(async function* (space: string, since?: string) {
			listings += 1;
			yield* original(space, since);
		});

		await engine.sweep();
		await engine.sweep();

		expect(listings).toBe(0);
	});

	it("resumes once a fresh grant wakes it", async () => {
		const { engine, credentials } = engineFor([], async () => undefined);

		credentials.reauthorize.mockRejectedValueOnce(noToken());

		await engine.sweepSpace(SPACE);
		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);

		engine.wake(SPACE);
		await engine.sweepSpace(SPACE);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(2);
	});

	it("parks it quietly when the appview says the space cannot be renewed", async () => {
		const logged: Array<{ event: string; level: string }> = [];

		const { engine, credentials } = engineFor([], async () => undefined, {
			engine: {
				canRenew: async () => false,
				log: (event, _detail, level = "warn") => void logged.push({ event, level }),
			},
		});

		credentials.reauthorize.mockRejectedValue(noToken());

		await engine.sweepSpace(SPACE);

		expect(logged).toContainEqual({ event: "space.dormant", level: "debug" });
	});

	it("warns when a space it should be able to renew goes dormant", async () => {
		const logged: Array<{ event: string; level: string }> = [];

		const { engine, credentials } = engineFor([], async () => undefined, {
			engine: { log: (event, _detail, level = "warn") => void logged.push({ event, level }) },
		});

		credentials.reauthorize.mockRejectedValue(noToken());

		await engine.sweepSpace(SPACE);

		expect(logged).toContainEqual({ event: "space.dormant", level: "warn" });
	});

	it("leaves a lapsed registration alone when the space cannot be renewed", async () => {
		const events: string[] = [];

		const { engine, credentials } = engineFor([], async () => undefined, {
			engine: {
				canRenew: async () => false,
				log: (event) => void events.push(event),
				store: {
					...store(),
					listRegistrations: async () => [
						{ space: SPACE, expiresAt: new Date(Date.now() - 86_400_000) },
					],
				},
			},
		});

		await engine.start();
		await engine.stop();

		expect(credentials.reauthorize).not.toHaveBeenCalled();
		expect(events).not.toContain("registration.lapsed");
		expect(events).not.toContain("space.dormant");
	});

	it("drops a space whose community is gone rather than parking it", async () => {
		orphaned = true;

		const events: string[] = [];

		const { engine, credentials } = engineFor([], async () => undefined, {
			engine: { log: (event) => void events.push(event) },
		});

		credentials.reauthorize.mockRejectedValue(noToken());

		await engine.sweepSpace(SPACE);

		expect(events).toContain("space.orphaned");
		expect(droppedSpaces).toEqual([SPACE]);
	});
});

describe("space revisions", () => {
	it("follows contiguous notifications without listing the space again", async () => {
		const { engine, spaceClient } = engineFor(
			[{ did: ALICE, rev: "3b", spaceRev: "3s1" }],
			async () => advanced("3b"),
		);

		await engine.sweepSpace(SPACE);
		await engine.drain();

		engine.notifyWrite(SPACE, ALICE, { rev: "3c", spaceRev: "3s2", prevSpaceRev: "3s1" });
		await engine.drain();

		expect(spaceClient.allWriters).toHaveBeenCalledTimes(1);
	});

	it("catches up from the last space revision after a gap", async () => {
		const pulled: string[] = [];

		const heads = new Map([
			[ALICE, "3b"],
			[BOB, "3b"],
		]);

		const { engine, spaceClient } = engineFor(
			[
				{ did: ALICE, rev: "3b", spaceRev: "3s1" },
				{ did: BOB, rev: "3b", spaceRev: "3s2" },
			],
			async (_space, author) => {
				pulled.push(author);

				return advanced(heads.get(author) ?? null);
			},
		);

		await engine.sweepSpace(SPACE);
		await engine.drain();
		pulled.length = 0;
		heads.set(ALICE, "3c");

		engine.notifyWrite(SPACE, ALICE, { rev: "3c", spaceRev: "3s4", prevSpaceRev: "3s3" });
		await settle();
		await engine.drain();

		expect(spaceClient.allWriters).toHaveBeenLastCalledWith(SPACE, "3s2");
		expect(pulled).toEqual([ALICE]);
	});
});

describe("writer removals", () => {
	it("drops a repo the writer set lists as removed, even one the space expects", async () => {
		cursors.set(ALICE, cursor(ALICE, "3a"));

		const pulled: string[] = [];
		const gone: string[] = [];

		const { engine } = engineFor(
			[{ did: ALICE, rev: "3a", removed: true }],
			async (_space, author) => void pulled.push(author),
			{ expected: [ALICE] },
		);

		engine.on("repoGone", (_space, author) => void gone.push(author));

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([]);
		expect(dropped).toEqual([ALICE]);
		expect(gone).toEqual([ALICE]);
	});

	it("drops a repo when a removal notice arrives", async () => {
		cursors.set(ALICE, cursor(ALICE, "3a"));

		const gone: string[] = [];
		const { engine } = engineFor([], async () => undefined);

		engine.on("repoGone", (_space, author) => void gone.push(author));

		engine.notifyRepoRemoved(SPACE, ALICE, { spaceRev: "3s2", prevSpaceRev: "3s1" });
		await vi.waitFor(() => expect(gone).toEqual([ALICE]));

		expect(dropped).toEqual([ALICE]);
	});

	it("applies removals it finds while catching up", async () => {
		const pulled: string[] = [];

		const { engine } = engineFor(
			[
				{ did: ALICE, rev: "3b", spaceRev: "3s1" },
				{ did: BOB, rev: "3b", spaceRev: "3s2", removed: true },
			],
			async (_space, author) => {
				pulled.push(author);

				return advanced("3b");
			},
		);

		await engine.catchUp(SPACE);
		await engine.drain();

		expect(pulled).toEqual([ALICE]);
		expect(dropped).toEqual([BOB]);
	});
});

describe("space notices", () => {
	it("drops a space only once reauthorizing confirms the deletion", async () => {
		const { engine, credentials } = engineFor([], async () => undefined);

		credentials.reauthorize.mockRejectedValueOnce(
			new SpaceCredentialError(SPACE, "spaceDeleted", "gone"),
		);

		await engine.confirmSpaceDeleted(SPACE);

		expect(credentials.reauthorize).toHaveBeenCalledWith(SPACE);
		expect(droppedSpaces).toEqual([SPACE]);
	});

	it("keeps a space whose deletion notice the authority does not confirm", async () => {
		const { engine, credentials } = engineFor([], async () => undefined);

		await engine.confirmSpaceDeleted(SPACE);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);
		expect(droppedSpaces).toEqual([]);
	});

	it("reauthorizes and catches up after a lapsed registration", async () => {
		const pulled: string[] = [];

		const { engine, spaceClient, credentials } = engineFor(
			[
				{ did: ALICE, rev: "3b", spaceRev: "3s1" },
				{ did: BOB, rev: "3b", spaceRev: "3s3" },
			],
			async (_space, author) => {
				pulled.push(author);

				return advanced("3b");
			},
		);

		await engine.sweepSpace(SPACE);
		await engine.drain();
		pulled.length = 0;
		credentials.reauthorize.mockClear();

		await engine.renewLapsedRegistration(SPACE, "3s4");
		await engine.drain();

		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);
		expect(spaceClient.allWriters).toHaveBeenLastCalledWith(SPACE, "3s3");
	});

	it("catches up when an authorization reports a newer space revision", async () => {
		let clock = new Date("2026-08-23T00:00:00.000Z").getTime();

		const { engine, spaceClient, credentials } = engineFor(
			[{ did: ALICE, rev: "3b", spaceRev: "3s1" }],
			async () => advanced("3b"),
			{ now: () => new Date(clock) },
		);

		credentials.reauthorize.mockImplementation(async () => ({
			expiresAt: new Date(clock + 60_000),
			spaceRev: null,
		}));

		await engine.sweepSpace(SPACE);
		await engine.drain();
		clock += 50_000;

		credentials.reauthorize.mockImplementation(async () => ({
			expiresAt: new Date(clock + 600_000),
			spaceRev: "3s5",
		}));

		await engine.sweepSpace(SPACE);
		await settle();
		await engine.drain();

		expect(spaceClient.allWriters).toHaveBeenCalledWith(SPACE, "3s1");
	});
});

describe("repos the AppView hosts", () => {
	const hostedStore = (hosted: string[], unsupported: string[] = []): SyncStore => {
		return {
			...store([ALICE]),
			hostedAuthors: async (_space, authors) => authors.filter((author) => hosted.includes(author)),
			isHosted: async (_space, author) => hosted.includes(author),
			spacesUnsupported: async (_space, author, host) => void unsupported.push(`${author} ${host}`),
		};
	};

	it("never pulls or drops a hosted repo during a sweep", async () => {
		cursors.set(BOB, cursor(BOB, "3a"));

		const pulled: string[] = [];

		const { engine } = engineFor([], async (_space, author) => void pulled.push(author), {
			engine: { store: hostedStore([BOB]) },
		});

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([ALICE]);
		expect(dropped).toEqual([]);
	});

	it("ignores write hints for a hosted repo", async () => {
		const pulled: string[] = [];

		const { engine } = engineFor([], async (_space, author) => void pulled.push(author), {
			engine: { store: hostedStore([ALICE]) },
		});

		engine.notifyWrite(SPACE, ALICE, { trigger: "clientHint" });
		await engine.drain();

		expect(pulled).toEqual([]);
	});

	it("reports a member whose host can't serve spaces", async () => {
		const unsupported: string[] = [];

		const { engine } = engineFor(
			[],
			async () => {
				throw new XrpcError(
					400,
					"InvalidToken",
					"Unsupported authorization type: Atproto-Space",
					"com.atproto.space.getRepo",
				);
			},
			{ engine: { store: hostedStore([], unsupported) } },
		);

		engine.on("failed", () => undefined);

		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();
		await settle();

		expect(unsupported).toEqual([`${ALICE} https://pds.test`]);
	});

	it("reports a member who publishes no KEM key", async () => {
		const unsupported: string[] = [];
		const missing = Object.assign(new Error("no #atproto_kem key"), { name: "MissingKemKeyError" });

		const { engine } = engineFor(
			[],
			async () => {
				throw missing;
			},
			{ engine: { store: hostedStore([], unsupported) } },
		);

		engine.on("failed", () => undefined);

		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();
		await settle();

		expect(unsupported).toEqual([`${ALICE} https://pds.test`]);
	});

	it("emits a published change like a synced one", () => {
		const changes: string[] = [];
		const { engine } = engineFor([], async () => undefined);

		engine.on("changed", (change) => void changes.push(change.author));

		engine.publish({ space: SPACE, author: ALICE, puts: [], deletes: [] });

		expect(changes).toEqual([ALICE]);
	});
});

describe("pausing the engine", () => {
	it("renews nothing while paused and renews again after a restart", async () => {
		vi.useFakeTimers();

		let clock = new Date("2026-08-23T00:00:00.000Z").getTime();

		const { engine, credentials } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: { registrationRenewMarginMs: 60_000 },
		});

		credentials.reauthorize.mockImplementation(async () => ({
			expiresAt: new Date(clock + 120_000),
		}));

		await engine.start();
		engine.pause();

		clock += 70_000;
		await vi.advanceTimersByTimeAsync(60_000);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);

		await engine.start();

		expect(credentials.reauthorize).toHaveBeenCalledTimes(2);

		clock += 70_000;
		await vi.advanceTimersByTimeAsync(30_000);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(3);
		await engine.stop();
		vi.useRealTimers();
	});

	it("syncs notified writes again after a restart", async () => {
		const pulled: string[] = [];

		const { engine } = engineFor([], async (_space, author) => {
			pulled.push(author);
		});

		await engine.start();
		engine.pause();
		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		expect(pulled).toEqual([]);

		await engine.start();
		await engine.drain();

		expect(pulled).toEqual([ALICE]);
		await engine.stop();
	});

	it("drops writes that waited past the pending window while paused", async () => {
		const pulled: string[] = [];

		const { engine } = engineFor([], async (_space, author) => {
			pulled.push(author);
		});

		await engine.start();
		engine.pause();

		engine.notifyWrite(SPACE, ALICE, {
			notifiedAt: Date.now() - PENDING_WRITE_TTL_MS - 1,
		});

		engine.notifyWrite(SPACE, BOB);
		await engine.start();
		await engine.drain();

		expect(pulled).toEqual([BOB]);
		expect(engine.pendingWrites()).toEqual([]);
		await engine.stop();
	});

	it("lists writes still waiting so another node can take them over", async () => {
		const { engine } = engineFor([], async () => undefined);

		await engine.start();
		engine.pause();

		engine.notifyWrite(SPACE, ALICE, {
			rev: "3rev1",
			trigger: "clientHint",
			notifiedAt: 1_000,
		});

		expect(engine.pendingWrites()).toEqual([
			{
				space: SPACE,
				author: ALICE,
				hint: { rev: "3rev1", trigger: "clientHint", notifiedAt: 1_000 },
			},
		]);

		await engine.stop();
	});

	it("runs one renewal pass at a time", async () => {
		vi.useFakeTimers();

		let clock = new Date("2026-08-23T00:00:00.000Z").getTime();

		const { engine, credentials } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: { registrationRenewMarginMs: 60_000 },
		});

		credentials.reauthorize.mockImplementation(async () => ({
			expiresAt: new Date(clock + 120_000),
		}));

		await engine.start();
		credentials.reauthorize.mockImplementation(() => new Promise(() => undefined));

		clock += 70_000;
		await vi.advanceTimersByTimeAsync(90_000);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(2);
		engine.pause();
		vi.useRealTimers();
	});
});

describe("idle spaces", () => {
	const idle = { idleAfterMs: 60_000, idleSweepIntervalMs: 600_000 };
	const start = new Date("2026-08-23T00:00:00.000Z").getTime();

	it("lets the registration of a space without writes lapse", async () => {
		vi.useFakeTimers();

		let clock = start;
		const events: string[] = [];

		const { engine, credentials } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: {
				idle,
				registrationRenewMarginMs: 60_000,
				log: (event) => void events.push(event),
			},
		});

		credentials.reauthorize.mockImplementation(async () => ({
			expiresAt: new Date(clock + 120_000),
		}));

		engine.notifyWrite(SPACE, ALICE);
		await engine.start();
		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);

		clock = start + 70_000;
		await vi.advanceTimersByTimeAsync(30_000);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);
		expect(engine.isIdle(SPACE)).toBe(true);
		await engine.stop();
		vi.useRealTimers();
	});

	it("renews again once a write arrives, without reporting a lapse", async () => {
		vi.useFakeTimers();

		let clock = start;
		const events: string[] = [];

		const { engine, credentials } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: {
				idle,
				registrationRenewMarginMs: 60_000,
				log: (event) => void events.push(event),
			},
		});

		credentials.reauthorize.mockImplementation(async () => ({
			expiresAt: new Date(clock + 120_000),
		}));

		engine.notifyWrite(SPACE, ALICE);
		await engine.start();

		clock = start + 70_000;
		await vi.advanceTimersByTimeAsync(30_000);

		clock = start + 130_000;
		engine.notifyWrite(SPACE, ALICE);
		await vi.advanceTimersByTimeAsync(30_000);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(2);
		expect(events).not.toContain("registration.lapsed");
		await engine.stop();
		vi.useRealTimers();
	});

	it("keeps renewing while writes keep arriving", async () => {
		vi.useFakeTimers();

		let clock = start;

		const { engine, credentials } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: { idle, registrationRenewMarginMs: 60_000 },
		});

		credentials.reauthorize.mockImplementation(async () => ({
			expiresAt: new Date(clock + 120_000),
		}));

		engine.notifyWrite(SPACE, ALICE);
		await engine.start();

		clock = start + 50_000;
		engine.notifyWrite(SPACE, ALICE);

		clock = start + 70_000;
		await vi.advanceTimersByTimeAsync(30_000);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(2);
		await engine.stop();
		vi.useRealTimers();
	});

	it("sweeps an idle space once per idle sweep interval", async () => {
		let clock = start;

		const { engine, spaceClient } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: { idle },
		});

		await engine.sweep();

		clock += 600_000;
		await engine.sweep();

		const swept = spaceClient.allWriters.mock.calls.length;

		clock += 300_000;
		await engine.sweep();

		expect(spaceClient.allWriters).toHaveBeenCalledTimes(swept);

		clock += 300_000;
		await engine.sweep();

		expect(spaceClient.allWriters).toHaveBeenCalledTimes(swept + 1);
	});

	it("sweeps an active space on every pass", async () => {
		const { engine, spaceClient } = engineFor([], async () => undefined, {
			engine: { idle },
		});

		engine.notifyWrite(SPACE, ALICE);
		await engine.sweep();
		await engine.sweep();

		expect(spaceClient.allWriters).toHaveBeenCalledTimes(2);
	});

	it("does not count its own sweep as activity", async () => {
		const { engine } = engineFor([{ did: ALICE, rev: "3b" }], async () => undefined, {
			engine: { idle },
		});

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(engine.isIdle(SPACE)).toBe(true);
	});

	it("sweeps from stored cursors when an expiry notice arrives without a checkpoint", async () => {
		const { engine, spaceClient, credentials } = engineFor(
			[{ did: ALICE, rev: "3b", spaceRev: "3s1" }],
			async () => advanced("3b"),
			{ engine: { idle } },
		);

		await engine.renewLapsedRegistration(SPACE, "3s1");
		await engine.drain();

		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);
		expect(spaceClient.allWriters).toHaveBeenLastCalledWith(SPACE);
		expect(engine.isIdle(SPACE)).toBe(false);
	});

	it("treats spaces registered within the idle sweep interval as active after a restart", async () => {
		const other = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkold";
		const clock = start;

		const { engine } = engineFor([], async () => undefined, {
			now: () => new Date(clock),
			engine: {
				idle,
				store: {
					...store(),
					listRegistrations: async () => [
						{ space: SPACE, expiresAt: new Date(clock - 60_000) },
						{ space: other, expiresAt: new Date(clock - 3_600_000) },
					],
				},
			},
		});

		await engine.start();

		expect(engine.isIdle(SPACE)).toBe(false);
		expect(engine.isIdle(other)).toBe(true);
		await engine.stop();
	});

	it("never calls a space idle without a policy", () => {
		const { engine } = engineFor([], async () => undefined);

		expect(engine.isIdle(SPACE)).toBe(false);
	});
});

describe("repo failure backoff", () => {
	it("backs off up to the configured maximum", async () => {
		const now = new Date("2026-08-23T00:00:00.000Z");

		const { engine } = engineFor(
			[],
			async () => {
				throw new Error("still broken");
			},
			{ now: () => now },
		);

		engine.on("failed", () => undefined);
		cursors.set(ALICE, cursor(ALICE, null, { state: "error", consecutiveFailures: 11 }));

		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		expect(cursors.get(ALICE)?.retryAfter?.getTime()).toBe(now.getTime() + 3_600_000);
	});
});

describe("hosts that stop answering correctly", () => {
	const HOST = "https://pds.test";

	const parkingStore = (parked: Set<string>): SyncStore => {
		return {
			...store(),
			listParkedHosts: async () => [...parked],
			parkHost: async (host) => void parked.add(host),
			unparkHost: async (host) => void parked.delete(host),
		};
	};

	const invalidUri = () => {
		return new XrpcError(
			400,
			"InvalidRequest",
			`invalid space URI: error-atproto-space-types-1 invalid space URI: ${SPACE}`,
			"com.atproto.space.getRepo",
		);
	};

	const failTimes = async (engine: SpaceSyncEngine, times: number) => {
		for (let attempt = 0; attempt < times; attempt += 1) {
			engine.notifyWrite(SPACE, ALICE);
			await engine.drain();
		}
	};

	it.each([
		["a host that rejects the space URI", invalidUri()],
		[
			"a host that rejects the space ref",
			new XrpcError(401, "AuthRequired", "bad space ref", "com.atproto.space.getRepo"),
		],
		[
			"a host that rejects the space credential",
			new XrpcError(
				401,
				"AuthenticationRequired",
				"authentication required",
				"com.atproto.space.getRepo",
			),
		],
		[
			"a host that answers 404 without an XRPC error",
			new XrpcError(
				404,
				"UpstreamFailure",
				"The deployment could not be found on Vercel.",
				"com.atproto.space.getRepo",
			),
		],
		[
			"a host whose name no longer resolves",
			new TypeError("fetch failed", {
				cause: Object.assign(new Error("getaddrinfo ENOTFOUND pds.test"), {
					code: "ENOTFOUND",
				}),
			}),
		],
	])("parks %s after three failures and warns once", async (_name, error) => {
		const parked = new Set<string>();
		const logged: Array<{ event: string; level: string }> = [];

		const { engine } = engineFor(
			[],
			async () => {
				throw error;
			},
			{
				engine: {
					store: parkingStore(parked),
					log: (event, _detail, level = "warn") => void logged.push({ event, level }),
				},
			},
		);

		engine.on("failed", () => undefined);

		await failTimes(engine, 2);

		expect(parked.size).toBe(0);

		await failTimes(engine, 1);

		expect(parked).toEqual(new Set([HOST]));

		expect(logged.filter((entry) => entry.level === "warn")).toEqual([
			{ event: "host.parked", level: "warn" },
		]);
	});

	it("skips repos on a parked host", async () => {
		const parked = new Set<string>();

		const sync = vi.fn(async () => {
			throw invalidUri();
		});

		const { engine } = engineFor([], sync, { engine: { store: parkingStore(parked) } });

		engine.on("failed", () => undefined);

		await failTimes(engine, 3);
		sync.mockClear();
		await failTimes(engine, 2);

		expect(sync).not.toHaveBeenCalled();
	});

	it("loads hosts another node parked when it starts", async () => {
		const parked = new Set([HOST]);
		const sync = vi.fn(async () => undefined);
		const { engine } = engineFor([], sync, { engine: { store: parkingStore(parked) } });

		await engine.start();
		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		expect(sync).not.toHaveBeenCalled();
		await engine.stop();
	});

	it("unparks a host once it notifies a write again", async () => {
		const parked = new Set<string>();
		let broken = true;
		const pulled: string[] = [];

		const { engine } = engineFor(
			[],
			async (_space, author) => {
				if (broken) throw invalidUri();

				pulled.push(author);
			},
			{ engine: { store: parkingStore(parked) } },
		);

		engine.on("failed", () => undefined);

		await failTimes(engine, 3);
		broken = false;
		await engine.hostNotified(ALICE);
		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		expect(parked.size).toBe(0);
		expect(pulled).toEqual([ALICE]);
	});
});

describe("hosts that rate-limit", () => {
	const rateLimited = () => {
		return new XrpcError(
			429,
			"RateLimitExceeded",
			"Rate Limit Exceeded",
			"com.atproto.space.listRepoOps",
			5,
		);
	};

	it("holds every repo on the host until the delay passes, then pulls them", async () => {
		vi.useFakeTimers();

		const pulled: string[] = [];
		const logged: Array<{ event: string; level: string }> = [];
		let limited = true;

		const { engine } = engineFor(
			[],
			async (_space, author) => {
				pulled.push(author);

				if (limited) throw rateLimited();
			},
			{ engine: { log: (event, _detail, level = "warn") => void logged.push({ event, level }) } },
		);

		const failed = vi.fn();

		engine.on("failed", failed);
		engine.notifyWrite(SPACE, ALICE);
		await vi.advanceTimersByTimeAsync(0);
		engine.notifyWrite(SPACE, BOB);
		await vi.advanceTimersByTimeAsync(0);

		expect(pulled).toEqual([ALICE]);

		limited = false;
		await vi.advanceTimersByTimeAsync(5_000);

		expect(pulled.slice(1).sort()).toEqual([ALICE, BOB].sort());
		expect(failed).not.toHaveBeenCalled();
		expect(cursors.get(ALICE)?.consecutiveFailures ?? 0).toBe(0);

		expect(
			logged.filter((entry) => entry.event === "repo.hostRateLimited").map((entry) => entry.level),
		).toEqual(["warn"]);

		vi.useRealTimers();
	});
});
