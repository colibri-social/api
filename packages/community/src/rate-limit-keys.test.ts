import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SecretBox } from "./crypto.js";
import { probeRateLimitKey, RATE_LIMIT_BYPASS_HEADER, RateLimitKeys } from "./rate-limit-keys.js";

const COMMUNITY = "did:plc:community";
const OTHER = "did:plc:other";
const SERVER = "https://pds.example.com";
const OWNER = "did:plc:owner";
const KEY = "bypass-key";

type ServerOptions = {
	limits?: boolean;
	key?: string;
	status?: number;
};

let database: TestDatabase;
let clock: number;
let probes: Array<string | null>;

const fakeServer = (options: ServerOptions = {}): typeof globalThis.fetch => {
	return async (_input, init) => {
		const sent = new Headers(init?.headers).get(RATE_LIMIT_BYPASS_HEADER);

		probes.push(sent);

		if (options.status) return new Response("", { status: options.status });

		const bypassed = options.key !== undefined && sent === options.key;
		const headers = new Headers();

		if (options.limits !== false && !bypassed) headers.set("RateLimit-Limit", "3000");

		return Response.json({ did: "did:web:pds.example.com" }, { headers });
	};
};

const build = async (server: ServerOptions = { key: KEY }) => {
	return new RateLimitKeys({
		db: database.db,
		tables: database.tables,
		secrets: await SecretBox.fromBase64(SecretBox.generateKeyBase64()),
		fetch: fakeServer(server),
		now: () => new Date(clock),
	});
};

const settle = () => {
	return new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(async () => {
	database = await openTestDatabase();
	clock = Date.parse("2026-12-05T12:00:00.000Z");
	probes = [];
});

afterEach(async () => {
	await database.destroy();
});

describe("probeRateLimitKey", () => {
	it("accepts a key the server lets through", async () => {
		expect(await probeRateLimitKey(SERVER, KEY, fakeServer({ key: KEY }))).toBe("valid");
		expect(probes).toEqual([null, KEY]);
	});

	it("rejects a key the server still limits", async () => {
		expect(await probeRateLimitKey(SERVER, "wrong", fakeServer({ key: KEY }))).toBe("keyRejected");
	});

	it("reports a server without rate limits", async () => {
		expect(await probeRateLimitKey(SERVER, KEY, fakeServer({ limits: false }))).toBe(
			"rateLimitsOff",
		);
	});

	it("reports a server that fails or can't be reached", async () => {
		expect(await probeRateLimitKey(SERVER, KEY, fakeServer({ status: 502 }))).toBe("unreachable");

		const offline: typeof globalThis.fetch = async () => {
			throw new TypeError("fetch failed");
		};

		expect(await probeRateLimitKey(SERVER, KEY, offline)).toBe("unreachable");
	});
});

describe("RateLimitKeys", () => {
	it("sends the key only for its community and server", async () => {
		const keys = await build();

		await keys.set({ community: COMMUNITY, pdsEndpoint: `${SERVER}/`, key: KEY, setBy: OWNER });

		expect(await keys.headersFor(COMMUNITY, SERVER)).toEqual({
			[RATE_LIMIT_BYPASS_HEADER]: KEY,
		});

		expect(await keys.headersFor(COMMUNITY, "https://elsewhere.example.com")).toBeUndefined();
		expect(await keys.headersFor(OTHER, SERVER)).toBeUndefined();
	});

	it("describes the stored key without revealing it", async () => {
		const keys = await build();

		await keys.set({ community: COMMUNITY, pdsEndpoint: SERVER, key: KEY, setBy: OWNER });

		expect(await keys.view(COMMUNITY)).toEqual({
			status: "active",
			setBy: OWNER,
			setAt: "2026-12-05T12:00:00.000Z",
		});

		expect(await keys.view(OTHER)).toBeNull();
	});

	it("stops sending a rejected key until a new one is set", async () => {
		const keys = await build();

		await keys.set({ community: COMMUNITY, pdsEndpoint: SERVER, key: KEY, setBy: OWNER });
		await keys.markRejected(COMMUNITY);

		expect(await keys.headersFor(COMMUNITY, SERVER)).toBeUndefined();
		expect(await keys.isActive(COMMUNITY)).toBe(false);
		expect((await keys.view(COMMUNITY))?.status).toBe("rejected");

		await keys.set({ community: COMMUNITY, pdsEndpoint: SERVER, key: KEY, setBy: OWNER });

		expect(await keys.isActive(COMMUNITY)).toBe(true);
	});

	it("forgets a removed key", async () => {
		const keys = await build();

		await keys.set({ community: COMMUNITY, pdsEndpoint: SERVER, key: KEY, setBy: OWNER });
		await keys.remove(COMMUNITY);

		expect(await keys.headersFor(COMMUNITY, SERVER)).toBeUndefined();
		expect(await keys.view(COMMUNITY)).toBeNull();
	});

	it("marks the key rejected when a recheck after a 429 fails", async () => {
		const keys = await build({ key: "rotated" });

		await keys.set({ community: COMMUNITY, pdsEndpoint: SERVER, key: KEY, setBy: OWNER });

		keys.rateLimited(COMMUNITY, SERVER);

		await vi.waitFor(async () => {
			expect((await keys.view(COMMUNITY))?.status).toBe("rejected");
		});
	});

	it("keeps a key the server still accepts after a 429", async () => {
		const keys = await build({ key: KEY });

		await keys.set({ community: COMMUNITY, pdsEndpoint: SERVER, key: KEY, setBy: OWNER });

		keys.rateLimited(COMMUNITY, SERVER);

		await vi.waitFor(() => {
			expect(probes).toHaveLength(2);
		});

		expect((await keys.view(COMMUNITY))?.status).toBe("active");
	});

	it("rechecks at most once a minute", async () => {
		const keys = await build({ key: KEY });

		await keys.set({ community: COMMUNITY, pdsEndpoint: SERVER, key: KEY, setBy: OWNER });

		keys.rateLimited(COMMUNITY, SERVER);
		keys.rateLimited(COMMUNITY, SERVER);

		await vi.waitFor(() => {
			expect(probes).toHaveLength(2);
		});

		await settle();

		expect(probes).toHaveLength(2);
	});
});
