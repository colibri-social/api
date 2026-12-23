import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { COLLECTIONS, channelSpace, SPACE_TYPES } from "@colibri-social/lexicons";
import { applyChange, type ProjectionDeps } from "@colibri-social/projections";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzleSyncStore } from "../stores.js";
import { type Blocklist, createBlocklist } from "./blocklist.js";
import { BlocklistEnforcer, type EnforcerContext } from "./enforcer.js";
import { createBlockedHostStore } from "./store.js";

const LABELER = "did:plc:labeler";
const COMMUNITY = "did:plc:communityaaaaaaaaaaaaaaaaaa";
const SYNCED = "did:plc:syncedaaaaaaaaaaaaaaaaaaaaaa";
const HOSTED = "did:plc:hostedaaaaaaaaaaaaaaaaaaaaaa";
const NEIGHBOUR = "did:plc:neighbouraaaaaaaaaaaaaaaaa";
const SPACE = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannel1");
const NOW = "2026-12-23T00:00:00.000Z";
const BAD = "https://bad.example";
const GOOD = "https://good.example";

let database: TestDatabase;
let projections: ProjectionDeps;
let blocklist: Blocklist;
let ctx: EnforcerContext;
let homes: Map<string, string>;
let sync: { notifyRepoRemoved: ReturnType<typeof vi.fn>; sweepNewSpace: ReturnType<typeof vi.fn> };

const setBlocked = async (blocked: boolean) => {
	await createBlockedHostStore(database).apply(
		LABELER,
		[{ host: "bad.example", blocked, labeledAt: NOW, expiresAt: null }],
		1,
	);

	await blocklist.reload();
};

const write = async (author: string, rkey: string) => {
	const put = {
		collection: COLLECTIONS.message,
		rkey,
		cid: `bafy${rkey}`,
		value: { $type: COLLECTIONS.message, text: rkey, createdAt: NOW },
	};

	await database.db
		.insert(database.tables.records)
		.values({ space: SPACE, author, ...put, indexedAt: NOW });

	await applyChange(projections, { space: SPACE, author, puts: [put], deletes: [] });
};

const authorsIn = async (table: "messages" | "records") => {
	const rows = await database.db
		.select({ author: database.tables[table].author })
		.from(database.tables[table]);

	return rows.map(({ author }) => author).sort();
};

const profiles = async () => {
	const rows = await database.db.select().from(database.tables.profileCache);

	return rows.map(({ did }) => did).sort();
};

beforeEach(async () => {
	database = await openTestDatabase();
	projections = { db: database.db, tables: database.tables, now: () => NOW };

	homes = new Map([
		[SYNCED, BAD],
		[HOSTED, BAD],
		[NEIGHBOUR, GOOD],
	]);

	const { db, tables } = database;

	const identity = {
		resolveDid: async (did: string) => {
			const pds = homes.get(did);

			if (!pds) throw new Error("unknown account");

			return { did, handle: null, pds, signingKey: "key" };
		},
	};

	blocklist = createBlocklist({
		source: LABELER,
		ownHosts: [],
		store: createBlockedHostStore(database),
		identity,
		log: { warn: vi.fn() } as never,
	});

	sync = { notifyRepoRemoved: vi.fn(), sweepNewSpace: vi.fn() };

	ctx = {
		database,
		projections,
		blocklist,
		identity,
		sync,
		syncStore: drizzleSyncStore(database, projections, { threadIdleSeconds: 60 }),
		config: { IDENTITY_CONCURRENCY: 4 },
		log: { info: vi.fn(), warn: vi.fn() },
	} as unknown as EnforcerContext;

	await db.insert(tables.channels).values({
		space: SPACE,
		community: COMMUNITY,
		spaceType: SPACE_TYPES.channelText,
		skey: "3lkchannel1",
		name: "general",
		position: 0,
		ownerOnly: false,
		allowedRoles: [],
		allowedMembers: [],
		visibleToRoles: [],
		visibleToMembers: [],
	});

	await write(SYNCED, "3mry5ybrkzc22");
	await write(HOSTED, "3mry5ybrlyk22");
	await write(NEIGHBOUR, "3mry5ybrmxs22");
});

afterEach(async () => {
	blocklist.stop();
	await database.destroy();
});

const seedAccounts = async () => {
	const { db, tables } = database;

	for (const author of [SYNCED, NEIGHBOUR]) {
		await ctx.syncStore.saveCursor({
			space: SPACE,
			author,
			appliedRev: "rev1",
			setHashBase64: "aGFzaA==",
			state: "active",
			consecutiveFailures: 0,
			retryAfter: null,
		});
	}

	await db.insert(tables.polyfillRepos).values({
		space: SPACE,
		author: HOSTED,
		mode: "polyfill",
		updatedAt: NOW,
	});

	for (const did of [SYNCED, HOSTED, NEIGHBOUR]) {
		await db.insert(tables.profileCache).values({ did, fetchedAt: NOW });
	}
};

describe("enforcing the blocklist", () => {
	beforeEach(seedAccounts);

	it("removes what a blocked PDS indexed but keeps the only copy of hosted records", async () => {
		await setBlocked(true);
		await new BlocklistEnforcer(ctx).run();

		expect(ctx.log.warn).not.toHaveBeenCalled();
		expect(await authorsIn("messages")).toEqual([NEIGHBOUR]);
		expect(await authorsIn("records")).toEqual([HOSTED, NEIGHBOUR].sort());
		expect(await profiles()).toEqual([NEIGHBOUR]);
		expect(await ctx.syncStore.loadCursor(SPACE, SYNCED)).toBeNull();
		expect(sync.notifyRepoRemoved).toHaveBeenCalledExactlyOnceWith(SPACE, SYNCED, {});
	});

	it("purges a host once", async () => {
		const enforcer = new BlocklistEnforcer(ctx);

		await setBlocked(true);
		await enforcer.run();
		await enforcer.run();

		expect(ctx.log.info).toHaveBeenCalledOnce();
	});

	it("restores hosted records and sweeps the Spaces after an unblock", async () => {
		const enforcer = new BlocklistEnforcer(ctx);
		const { db, tables } = database;

		await db.insert(tables.spaces).values({
			uri: SPACE,
			authority: COMMUNITY,
			spaceType: SPACE_TYPES.channelText,
			skey: "3lkchannel1",
			community: COMMUNITY,
			host: GOOD,
			createdAt: NOW,
		});

		await db.insert(tables.members).values({ community: COMMUNITY, did: SYNCED, joinedAt: NOW });

		await setBlocked(true);
		await enforcer.run();
		await setBlocked(false);
		await enforcer.run();

		expect(ctx.log.warn).not.toHaveBeenCalled();
		expect(await authorsIn("messages")).toEqual([HOSTED, NEIGHBOUR].sort());
		expect(sync.sweepNewSpace).toHaveBeenCalledWith(SPACE);
		expect(await db.select().from(tables.blockedHosts)).toEqual([]);
	});

	it("hides an account that moves to a blocked PDS and shows it after it leaves", async () => {
		const enforcer = new BlocklistEnforcer(ctx);

		homes.set(HOSTED, GOOD);
		await setBlocked(true);
		await enforcer.run();
		expect(await authorsIn("messages")).toContain(HOSTED);

		homes.set(HOSTED, BAD);
		await enforcer.identityChanged(HOSTED, GOOD);
		expect(await authorsIn("messages")).not.toContain(HOSTED);

		homes.set(HOSTED, GOOD);
		await enforcer.identityChanged(HOSTED, BAD);
		expect(await authorsIn("messages")).toContain(HOSTED);
	});

	it("keeps the records of an account whose PDS can't be resolved", async () => {
		homes.delete(NEIGHBOUR);
		await setBlocked(true);
		await new BlocklistEnforcer(ctx).run();

		expect(await authorsIn("messages")).toEqual([NEIGHBOUR]);

		const [row] = await database.db
			.select()
			.from(database.tables.blockedHosts)
			.where(eq(database.tables.blockedHosts.host, "bad.example"));

		expect(row?.purgedAt).not.toBeNull();
	});
});
