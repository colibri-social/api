import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import {
	CommunityLoader,
	type CommunityWriter,
	Membership,
	type RecordWrite,
} from "@colibri-social/community";
import { MissingPdsError } from "@colibri-social/identity";
import { COLLECTIONS, communitySpaces } from "@colibri-social/lexicons";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { silentAnnouncer } from "./announce.js";
import type { AppContext } from "./context.js";
import {
	createDefaultCommunity,
	MISSING_RECHECK_MS,
	RETRY_AFTER_MS,
	seedDefaultCommunityGrants,
} from "./default-community.js";
import { ActorViews } from "./views/actor.js";
import type { ServerFrame } from "./ws/events.js";

vi.mock("./push-delivery.js", () => ({
	pushDelivery: () => ({ readMoved: () => {} }),
}));

const NOW = new Date("2026-12-01T00:00:00.000Z");
const PLAYGROUND = "did:plc:playgroundxxxxxxxxxxxxxxxxxx";
const OWNER = "did:plc:ownerxxxxxxxxxxxxxxxxxxxxxxxx";
const NEWCOMER = "did:plc:newcomerxxxxxxxxxxxxxxxxxxxx";
const LEAVER = "did:plc:leaverxxxxxxxxxxxxxxxxxxxxxxx";
const BRIDGE = "did:web:bridge.example.com";
const OTHER_SPACE = "did:plc:otherspacexxxxxxxxxxxxxxxxxx";

let database: TestDatabase;
let ctx: AppContext;
let membership: Membership;
let announced: { did: string; frame: ServerFrame }[];
let failNextWrite: boolean;
let clock: number;
let warnings: string[];

const fakeWriter = (): CommunityWriter => {
	return {
		spaces: (community: string) => communitySpaces(community),
		put: async (community: string, write: RecordWrite) => {
			if (failNextWrite) {
				failNextWrite = false;

				throw new Error("pds unreachable");
			}

			if (write.collection === COLLECTIONS.member) {
				const record = write.record as {
					subject: string;
					roles?: string[];
					joinedAt: string;
				};

				await database.db.insert(database.tables.members).values({
					community,
					did: record.subject,
					roles: record.roles ?? [],
					joinedAt: record.joinedAt,
					nickname: null,
				});
			}

			return {
				uri: `at://${community}/${write.collection}/${write.rkey}`,
				rkey: write.rkey,
			};
		},
	} as unknown as CommunityWriter;
};

const isMember = async (did: string) => {
	const rows = await database.db
		.select()
		.from(database.tables.members)
		.where(
			and(eq(database.tables.members.community, PLAYGROUND), eq(database.tables.members.did, did)),
		);

	return rows.length > 0;
};

const grants = async () => {
	const rows = await database.db
		.select({ did: database.tables.defaultCommunityGrants.did })
		.from(database.tables.defaultCommunityGrants)
		.where(eq(database.tables.defaultCommunityGrants.community, PLAYGROUND));

	return rows.map((row) => row.did).sort();
};

const leave = async (did: string) => {
	await database.db
		.delete(database.tables.members)
		.where(
			and(eq(database.tables.members.community, PLAYGROUND), eq(database.tables.members.did, did)),
		);
};

const contextWith = (defaultCommunity: string | undefined) => {
	const loader = new CommunityLoader({ db: database.db, tables: database.tables });

	membership = new Membership({
		db: database.db,
		tables: database.tables,
		loader,
		writer: fakeWriter(),
		now: () => NOW,
	});

	ctx = {
		announce: {
			...silentAnnouncer,
			toUser: (did: string, frame: ServerFrame) => announced.push({ did, frame }),
		},
		config: {
			PUBLIC_URL: "https://appview.test",
			DEFAULT_COMMUNITY_DID: defaultCommunity,
		},
		database,
		loader,
		log: { info: () => {}, warn: (_data: unknown, msg: string) => warnings.push(msg) },
		identity: {
			resolveDid: async (did: string) => {
				if (did === BRIDGE) throw new MissingPdsError(did);

				return null;
			},
			resolveVerifiedHandle: async () => null,
			resolveVerifiedHandles: async () => new Map(),
		},
	} as unknown as AppContext;

	return createDefaultCommunity(ctx, membership, { now: () => clock });
};

beforeEach(async () => {
	database = await openTestDatabase();
	announced = [];
	failNextWrite = false;
	clock = NOW.getTime();
	warnings = [];

	const spaces = communitySpaces(PLAYGROUND);

	await database.db.insert(database.tables.communities).values({
		did: PLAYGROUND,
		name: "Playground",
		labelers: [],
		profileSpace: spaces.profile,
		configSpace: spaces.configuration,
		membersSpace: spaces.members,
		moderationSpace: spaces.moderation,
		indexedAt: NOW.toISOString(),
	});

	await database.db.insert(database.tables.roles).values({
		community: PLAYGROUND,
		rkey: "member",
		name: "member",
		color: null,
		permissions: [],
		position: 0,
		hoisted: false,
		mentionable: false,
		protected: false,
		isDefault: true,
		channelOverrides: [],
	});

	await database.db.insert(database.tables.members).values({
		community: PLAYGROUND,
		did: OWNER,
		roles: ["owner"],
		joinedAt: NOW.toISOString(),
		nickname: null,
	});
});

afterEach(async () => {
	vi.restoreAllMocks();
	await database.close();
});

describe("createDefaultCommunity", () => {
	it("does nothing without a default community", async () => {
		await contextWith(undefined).ensure(NEWCOMER);

		expect(await isMember(NEWCOMER)).toBe(false);
		expect(await grants()).toEqual([]);
	});

	it("joins a new user, records the grant, and announces the join", async () => {
		await contextWith(PLAYGROUND).ensure(NEWCOMER);

		expect(await isMember(NEWCOMER)).toBe(true);
		expect(await grants()).toEqual([NEWCOMER]);
		expect(announced.map((entry) => entry.did)).toContain(NEWCOMER);
	});

	it("records a grant for an existing member without joining again", async () => {
		await contextWith(PLAYGROUND).ensure(OWNER);

		expect(await grants()).toEqual([OWNER]);
		expect(announced).toEqual([]);
	});

	it("keeps a user out after they leave", async () => {
		await contextWith(PLAYGROUND).ensure(LEAVER);
		await leave(LEAVER);
		await contextWith(PLAYGROUND).ensure(LEAVER);

		expect(await isMember(LEAVER)).toBe(false);
	});

	it("retries a failed join only after the retry delay", async () => {
		const defaultCommunity = contextWith(PLAYGROUND);

		failNextWrite = true;

		await expect(defaultCommunity.ensure(NEWCOMER)).rejects.toThrow("pds unreachable");
		expect(await grants()).toEqual([]);

		await defaultCommunity.ensure(NEWCOMER);

		expect(await isMember(NEWCOMER)).toBe(false);

		clock += RETRY_AFTER_MS;

		await defaultCommunity.ensure(NEWCOMER);

		expect(await isMember(NEWCOMER)).toBe(true);
		expect(await grants()).toEqual([NEWCOMER]);
	});

	it("stops trying while the default community doesn't exist", async () => {
		const MISSING = "did:plc:missingxxxxxxxxxxxxxxxxxxxxx";
		const defaultCommunity = contextWith(MISSING);
		const join = vi.spyOn(membership, "join");

		await defaultCommunity.ensure(NEWCOMER);
		await defaultCommunity.ensure(LEAVER);

		expect(join).toHaveBeenCalledTimes(1);
		expect(warnings).toEqual(["defaultCommunity.missing"]);

		clock += MISSING_RECHECK_MS;

		await defaultCommunity.ensure(LEAVER);

		expect(join).toHaveBeenCalledTimes(2);
		expect(warnings).toEqual(["defaultCommunity.missing"]);
	});

	it("keeps an account without a PDS out", async () => {
		await contextWith(PLAYGROUND).ensure(BRIDGE);

		expect(await isMember(BRIDGE)).toBe(false);
		expect(await grants()).toEqual([BRIDGE]);
		expect(announced).toEqual([]);
	});

	it("keeps a bot-labelled account out", async () => {
		vi.spyOn(ActorViews.prototype, "isBot").mockImplementation(async (did) => did === NEWCOMER);

		await contextWith(PLAYGROUND).ensure(NEWCOMER);

		expect(await isMember(NEWCOMER)).toBe(false);
		expect(await grants()).toEqual([NEWCOMER]);
		expect(announced).toEqual([]);
	});

	it("keeps a bridge with a registration out", async () => {
		await database.db.insert(database.tables.bridgeRegistrations).values({
			community: OTHER_SPACE,
			id: "registration",
			bridge: NEWCOMER,
			platform: "external",
			remoteSpace: OTHER_SPACE,
			remoteSpaceName: "Other",
			links: [],
			createdBy: OWNER,
			createdAt: NOW.toISOString(),
		});

		await contextWith(PLAYGROUND).ensure(NEWCOMER);

		expect(await isMember(NEWCOMER)).toBe(false);
		expect(await grants()).toEqual([NEWCOMER]);
		expect(announced).toEqual([]);
	});

	it("joins once when calls overlap", async () => {
		const defaultCommunity = contextWith(PLAYGROUND);

		await Promise.all([defaultCommunity.ensure(NEWCOMER), defaultCommunity.ensure(NEWCOMER)]);

		expect(await isMember(NEWCOMER)).toBe(true);
		expect(await grants()).toEqual([NEWCOMER]);
	});
});

describe("seedDefaultCommunityGrants", () => {
	it("records a grant for every current member", async () => {
		contextWith(PLAYGROUND);

		expect(await seedDefaultCommunityGrants(ctx)).toBe(1);
		expect(await grants()).toEqual([OWNER]);
		expect(await seedDefaultCommunityGrants(ctx)).toBe(1);
		expect(await grants()).toEqual([OWNER]);
	});
});
