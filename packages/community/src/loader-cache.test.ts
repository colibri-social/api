import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMUNITY, seedMember } from "../test/heal-fixtures.js";
import { CommunityLoader } from "./loader.js";
import { LoaderCache } from "./loader-cache.js";

const MEMBER = "did:plc:memberxxxxxxxxxxxxxxxxxxxxx";
const OTHER = "did:plc:otherxxxxxxxxxxxxxxxxxxxxxx";

const cacheWith = (overrides: { maxEntries?: number } = {}) => {
	let clock = 0;
	const scheduled: Array<() => void> = [];

	const cache = new LoaderCache({
		ttlMs: 1_000,
		maxEntries: overrides.maxEntries ?? 100,
		settleMs: 500,
		now: () => clock,
		schedule: (run) => {
			scheduled.push(run);
		},
	});

	return {
		cache,
		advance: (ms: number) => {
			clock += ms;
		},
		settle: () => {
			for (const run of scheduled.splice(0)) run();
		},
	};
};

describe("LoaderCache", () => {
	it("reports each lookup as a hit or a miss by key kind", async () => {
		const lookups: Array<[string, boolean]> = [];
		let clock = 0;

		const cache = new LoaderCache({
			ttlMs: 1_000,
			maxEntries: 100,
			settleMs: 500,
			now: () => clock,
			onLookup: (kind, hit) => void lookups.push([kind, hit]),
		});

		await cache.get(COMMUNITY, `authz ${MEMBER}`, async () => "row");
		await cache.get(COMMUNITY, `authz ${MEMBER}`, async () => "row");
		clock += 1_000;
		await cache.get(COMMUNITY, `authz ${MEMBER}`, async () => "row");
		await cache.get(COMMUNITY, "roles", async () => "row");

		expect(lookups).toEqual([
			["authz", false],
			["authz", true],
			["authz", false],
			["roles", false],
		]);
	});

	it("shares one load for the same key until the entry expires", async () => {
		const { cache, advance } = cacheWith();
		const load = vi.fn(async () => "row");

		await cache.get(COMMUNITY, "community", load);
		await cache.get(COMMUNITY, "community", load);
		advance(1_000);
		await cache.get(COMMUNITY, "community", load);

		expect(load).toHaveBeenCalledTimes(2);
	});

	it("drops a community on invalidation and again once the write settles", async () => {
		const { cache, settle } = cacheWith();
		const load = vi.fn(async () => "row");

		await cache.get(COMMUNITY, "roles", load);
		cache.invalidate(COMMUNITY);
		await cache.get(COMMUNITY, "roles", load);
		await cache.get(COMMUNITY, "roles", load);
		settle();
		await cache.get(COMMUNITY, "roles", load);

		expect(load).toHaveBeenCalledTimes(3);
	});

	it("keeps other communities through an invalidation", async () => {
		const { cache } = cacheWith();
		const load = vi.fn(async () => "row");

		await cache.get(COMMUNITY, "roles", load);
		await cache.get("did:plc:elsewhere", "roles", load);
		cache.invalidate(COMMUNITY);
		await cache.get("did:plc:elsewhere", "roles", load);

		expect(load).toHaveBeenCalledTimes(2);
	});

	it("loads again after a failed load", async () => {
		const { cache } = cacheWith();
		const load = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue("row");

		await expect(cache.get(COMMUNITY, "roles", load)).rejects.toThrow("down");
		await expect(cache.get(COMMUNITY, "roles", load)).resolves.toBe("row");
	});

	it("stays within its entry limit", async () => {
		const { cache } = cacheWith({ maxEntries: 2 });
		const load = vi.fn(async () => "row");

		await cache.get("did:plc:a", "roles", load);
		await cache.get("did:plc:b", "roles", load);
		await cache.get("did:plc:c", "roles", load);
		await cache.get("did:plc:c", "roles", load);
		await cache.get("did:plc:a", "roles", load);

		expect(load).toHaveBeenCalledTimes(4);
	});
});

describe("CommunityLoader cache", () => {
	let database: TestDatabase;

	beforeEach(async () => {
		database = await openTestDatabase();
	});

	afterEach(async () => {
		await database.close();
	});

	const cachedLoader = () => {
		return new CommunityLoader({
			db: database.db,
			tables: database.tables,
			cache: { ttlMs: 60_000, maxEntries: 100, settleMs: 5_000, schedule: () => {} },
		});
	};

	it("serves a member's permissions from memory until the community changes", async () => {
		const loader = cachedLoader();

		await seedMember(database, MEMBER, []);

		expect((await loader.authz(COMMUNITY, MEMBER)).member).not.toBeNull();
		expect((await loader.authz(COMMUNITY, OTHER)).member).toBeNull();

		await seedMember(database, OTHER, []);

		expect((await loader.authz(COMMUNITY, OTHER)).member).toBeNull();

		loader.invalidate(COMMUNITY);

		expect((await loader.authz(COMMUNITY, OTHER)).member).not.toBeNull();
	});

	it("keeps the member count in memory until the community changes", async () => {
		const loader = cachedLoader();

		await seedMember(database, MEMBER, []);

		expect(await loader.memberCount(COMMUNITY)).toBe(1);

		await seedMember(database, OTHER, []);

		expect(await loader.memberCount(COMMUNITY)).toBe(1);
		expect(await loader.memberCount("did:plc:elsewhere")).toBe(0);

		loader.invalidate(COMMUNITY);

		expect(await loader.memberCount(COMMUNITY)).toBe(2);
	});

	it("reads the database every time without a cache", async () => {
		const loader = new CommunityLoader({ db: database.db, tables: database.tables });

		expect((await loader.authz(COMMUNITY, OTHER)).member).toBeNull();

		await seedMember(database, OTHER, []);

		expect((await loader.authz(COMMUNITY, OTHER)).member).not.toBeNull();
	});
});
