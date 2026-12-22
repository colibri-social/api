import { SpaceCredentialError } from "@colibri-social/space";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	ALICE,
	advanced,
	BOB,
	deferred,
	engineFor,
	resetState,
	SPACE,
	state,
	store,
} from "../test/engine-fixtures.js";
import { PENDING_WRITE_TTL_MS } from "./pending-writes.js";

beforeEach(resetState);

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

		state.dropSpaceFails = true;

		engine.notifySpaceDeleted(SPACE);

		await vi.waitFor(() =>
			expect(logged.map((entry) => entry.event)).toContain("dropSpace.failed"),
		);

		expect(state.droppedSpaces).toEqual([]);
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
		state.orphaned = true;

		const events: string[] = [];

		const { engine, credentials } = engineFor([], async () => undefined, {
			engine: { log: (event) => void events.push(event) },
		});

		credentials.reauthorize.mockRejectedValue(noToken());

		await engine.sweepSpace(SPACE);

		expect(events).toContain("space.orphaned");
		expect(state.droppedSpaces).toEqual([SPACE]);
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

	it("sweeps from stored state.cursors when an expiry notice arrives without a checkpoint", async () => {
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

	it("pulls new writes ahead of waiting sweep work after a lapsed registration", async () => {
		const other = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkother";
		const carol = "did:plc:carol";
		const pulled: string[] = [];
		const gate = deferred();

		const { engine } = engineFor(
			[
				{ did: ALICE, rev: "3b" },
				{ did: BOB, rev: "3b" },
			],
			async (space, author) => {
				pulled.push(`${space === other ? "lapsed" : "swept"}:${author}`);

				if (pulled.length === 1) await gate.promise;
			},
			{
				expected: [carol],
				engine: { concurrency: 1 },
			},
		);

		await engine.sweepSpace(SPACE);
		await engine.renewLapsedRegistration(other, "3s1");
		gate.resolve();
		await engine.drain();

		expect(pulled).toEqual([
			`swept:${ALICE}`,
			`lapsed:${ALICE}`,
			`lapsed:${BOB}`,
			`swept:${BOB}`,
			`swept:${carol}`,
			`lapsed:${carol}`,
		]);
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
