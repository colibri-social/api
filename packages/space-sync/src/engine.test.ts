import {
	emptySetHash,
	SpaceCredentialError,
	setHashToBase64,
	XrpcError,
} from "@colibri-social/space";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	ALICE,
	AUTHORITY,
	advanced,
	BOB,
	cursor,
	deferred,
	engineFor,
	resetState,
	SPACE,
	settle,
	state,
	store,
} from "../test/engine-fixtures.js";
import type { SpaceSyncEngine } from "./engine.js";
import type { ChangeTiming, SyncStore } from "./types.js";

beforeEach(resetState);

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
		state.cursors.set(ALICE, cursor(ALICE, "3a"));

		const pulled: string[] = [];

		const { engine } = engineFor([{ did: ALICE, rev: "3b" }], async (_space, author) => {
			pulled.push(author);
		});

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([ALICE]);
	});

	it("leaves a repo alone when its revision has not moved", async () => {
		state.cursors.set(ALICE, cursor(ALICE, "3b"));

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

		state.cursors.set(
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

		state.cursors.set(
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
		state.cursors.set(BOB, cursor(BOB, "3a"));

		const { engine } = engineFor([{ did: ALICE, rev: "3b" }], async () => undefined);

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(state.dropped).toEqual([BOB]);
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
		state.cursors.set(ALICE, cursor(ALICE, "3a"));

		const pulled: string[] = [];

		const { engine } = engineFor([], async (_space, author) => void pulled.push(author), {
			expected: [ALICE],
		});

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([ALICE]);
	});

	it("does not drop an expected repo the authority leaves out of its writer set", async () => {
		state.cursors.set(ALICE, cursor(ALICE, "3a"));

		const { engine } = engineFor([], async () => undefined, { expected: [ALICE] });

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(state.dropped).toEqual([]);
	});

	it("still drops a repo that is neither listed nor expected", async () => {
		state.cursors.set(BOB, cursor(BOB, "3a"));

		const { engine } = engineFor([], async () => undefined, { expected: [ALICE] });

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(state.dropped).toEqual([BOB]);
	});

	it("leaves an expected repo alone while it is backing off", async () => {
		const now = new Date("2026-08-23T00:00:00.000Z");

		state.cursors.set(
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
		expect(state.dropped).toEqual([]);
	});

	it("still syncs a listed writer whose last probe found nothing", async () => {
		state.cursors.set(
			ALICE,
			cursor(ALICE, null, { setHashBase64: setHashToBase64(emptySetHash()) }),
		);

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

		expect(state.droppedSpaces).toEqual([SPACE]);
	});

	it("lets an outage surface rather than treating it as a deletion", async () => {
		const { engine } = engineFor([], async () => undefined, {
			listThrows: new SpaceCredentialError(SPACE, "upstream", "bad gateway"),
		});

		await expect(engine.sweepSpace(SPACE)).rejects.toBeInstanceOf(SpaceCredentialError);
		expect(state.droppedSpaces).toEqual([]);
	});
});

describe("daily checks of empty repos", () => {
	const HOUR_MS = 60 * 60 * 1000;
	const START = new Date("2026-12-01T12:00:00.000Z").getTime();
	const members = Array.from({ length: 240 }, (_, index) => `did:plc:member${index}`);
	const oncePerMember = Object.fromEntries(members.map((did) => [did, 1]));

	let now: number;
	let pulled: string[];

	const memberEngine = (options: { listThrows?: unknown } = {}) => {
		return engineFor(
			[],
			async (_space, author) => void pulled.push(author),
			Object.assign(options, {
				expected: members,
				now: () => new Date(now),
				engine: {
					idle: { idleAfterMs: HOUR_MS, idleSweepIntervalMs: HOUR_MS },
				},
			}),
		).engine;
	};

	const sweepAt = async (engine: SpaceSyncEngine, hour: number) => {
		const before = pulled.length;

		now = START + hour * HOUR_MS;
		await engine.sweepSpace(SPACE);
		await engine.drain();

		return pulled.length - before;
	};

	const pullCounts = () => {
		const counts: Record<string, number> = {};

		for (const did of pulled) counts[did] = (counts[did] ?? 0) + 1;

		return counts;
	};

	beforeEach(() => {
		now = START;
		pulled = [];

		for (const did of members) {
			state.cursors.set(did, cursor(did, null, { setHashBase64: setHashToBase64(emptySetHash()) }));
		}
	});

	it("checks each repo once a day, spread over the day", async () => {
		const engine = memberEngine();
		const perSweep: number[] = [];

		await sweepAt(engine, 0);
		pulled = [];

		for (let hour = 1; hour <= 24; hour++) perSweep.push(await sweepAt(engine, hour));

		expect(pullCounts()).toEqual(oncePerMember);
		expect(Math.max(...perSweep)).toBeLessThan(members.length / 8);
	});

	it("neither repeats nor misses a check when the engine restarts", async () => {
		for (let hour = 1; hour <= 24; hour++) await sweepAt(memberEngine(), hour);

		expect(pullCounts()).toEqual(oncePerMember);
	});

	it("catches up on the checks of a sweep that failed", async () => {
		const options: { listThrows?: unknown } = {};
		const engine = memberEngine(options);

		await sweepAt(engine, 0);
		pulled = [];

		for (let hour = 1; hour <= 24; hour++) {
			options.listThrows = hour === 5 ? new Error("the PDS is down") : undefined;

			await sweepAt(engine, hour).catch(() => undefined);
		}

		expect(pullCounts()).toEqual(oncePerMember);
	});

	it("leaves room for a new message while many checks wait", async () => {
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
				await held;
			},
			{
				expected: members,
				now: () => new Date(now),
				engine: {
					concurrency: 4,
					idle: { idleAfterMs: HOUR_MS, idleSweepIntervalMs: 24 * HOUR_MS },
				},
			},
		);

		await engine.sweepSpace(SPACE);
		await vi.waitFor(() => expect(pulled).toHaveLength(1));
		engine.notifyWrite(SPACE, ALICE);
		await vi.waitFor(() => expect(pulled).toContain(ALICE));

		expect(pulled).toHaveLength(2);

		release();
		await engine.drain();

		expect(pulled).toHaveLength(members.length + 1);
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

		const recorded = state.cursors.get(ALICE);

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

		const first = state.cursors.get(ALICE)?.retryAfter?.getTime() ?? 0;

		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		const second = state.cursors.get(ALICE)?.retryAfter?.getTime() ?? 0;

		expect(state.cursors.get(ALICE)?.consecutiveFailures).toBe(2);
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
		expect(state.cursors.get(ALICE)?.consecutiveFailures).toBe(1);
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
		state.cursors.set(ALICE, cursor(ALICE, "3a"));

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
		expect(state.dropped).toEqual([ALICE]);
		expect(gone).toEqual([ALICE]);
	});

	it("drops a repo when a removal notice arrives", async () => {
		state.cursors.set(ALICE, cursor(ALICE, "3a"));

		const gone: string[] = [];
		const { engine } = engineFor([], async () => undefined);

		engine.on("repoGone", (_space, author) => void gone.push(author));

		engine.notifyRepoRemoved(SPACE, ALICE, { spaceRev: "3s2", prevSpaceRev: "3s1" });
		await vi.waitFor(() => expect(gone).toEqual([ALICE]));

		expect(state.dropped).toEqual([ALICE]);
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
		expect(state.dropped).toEqual([BOB]);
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
		expect(state.droppedSpaces).toEqual([SPACE]);
	});

	it("keeps a space whose deletion notice the authority does not confirm", async () => {
		const { engine, credentials } = engineFor([], async () => undefined);

		await engine.confirmSpaceDeleted(SPACE);

		expect(credentials.reauthorize).toHaveBeenCalledTimes(1);
		expect(state.droppedSpaces).toEqual([]);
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
		state.cursors.set(BOB, cursor(BOB, "3a"));

		const pulled: string[] = [];

		const { engine } = engineFor([], async (_space, author) => void pulled.push(author), {
			engine: { store: hostedStore([BOB]) },
		});

		await engine.sweepSpace(SPACE);
		await engine.drain();

		expect(pulled).toEqual([ALICE]);
		expect(state.dropped).toEqual([]);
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
		state.cursors.set(ALICE, cursor(ALICE, null, { state: "error", consecutiveFailures: 11 }));

		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		expect(state.cursors.get(ALICE)?.retryAfter?.getTime()).toBe(now.getTime() + 3_600_000);
	});
});
