import { XrpcError } from "@colibri-social/space";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ALICE, BOB, engineFor, resetState, SPACE, state, store } from "../test/engine-fixtures.js";
import type { SpaceSyncEngine } from "./engine.js";
import type { SyncStore } from "./types.js";

beforeEach(resetState);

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
		expect(state.cursors.get(ALICE)?.consecutiveFailures ?? 0).toBe(0);

		expect(
			logged.filter((entry) => entry.event === "repo.hostRateLimited").map((entry) => entry.level),
		).toEqual(["warn"]);

		vi.useRealTimers();
	});
});
