import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { type ActorAuthz, CommunityLoader } from "@colibri-social/community";
import { channelSpace, SPACE_TYPES, threadSpace } from "@colibri-social/lexicons";
import type { AppContext } from "../context.js";
import { ActorViews } from "./actor.js";
import { ChannelViews } from "./channel.js";
import { ThreadViews } from "./thread.js";

export const COMMUNITY = "did:plc:2hnjxkqm6bpuvvpjbztkxxxx";
export const AUTHOR = "did:plc:7fkdlwjqmzcuvvpjbztkaaaa";
const CHANNEL_SKEY = "3lkchanneltest0";
export const SPACE = channelSpace(COMMUNITY, SPACE_TYPES.channelText, CHANNEL_SKEY);
export const THREAD_SKEY = "3lkthreadtest00";
export const THREAD = threadSpace(COMMUNITY, THREAD_SKEY);
export const NOW = "2026-08-23T00:00:00.000Z";

export let database: TestDatabase;
export let ctx: AppContext;
export let actors: ActorViews;
export let channels: ChannelViews;
export let threads: ThreadViews;

export const authz = (): ActorAuthz => {
	return {
		community: COMMUNITY,
		actor: AUTHOR,
		member: true,
		isOwner: true,
		isBanned: false,
		roles: [],
		overrides: [],
	} as unknown as ActorAuthz;
};

export const putMessage = async (rkey: string) => {
	await database.db.insert(database.tables.messages).values({
		space: SPACE,
		author: AUTHOR,
		rkey,
		placement: rkey,
		community: COMMUNITY,
		text: "the message it started from",
		createdAt: NOW,
		fromLegacyRepo: false,
		indexedAt: NOW,
	});
};

export const putThread = async (anchorRkey?: string) => {
	await database.db.insert(database.tables.threads).values({
		space: THREAD,
		community: COMMUNITY,
		channel: SPACE,
		skey: THREAD_SKEY,
		name: "side conversation",
		createdBy: AUTHOR,
		createdAt: NOW,
		visibleToRoles: [],
		visibleToMembers: [],
		lastActivityAt: NOW,
		indexedAt: NOW,
		...(anchorRkey ? { anchorSpace: SPACE, anchorAuthor: AUTHOR, anchorRkey } : {}),
	});
};

export const openThreadFixture = async () => {
	database = await openTestDatabase();

	ctx = {
		database,
		config: { PUBLIC_URL: "https://appview.test", SIGNING_KEY: "a".repeat(64) },
		loader: new CommunityLoader({ db: database.db, tables: database.tables }),
		linkEmbeds: {
			peek: () => undefined,
			resolve: async () => new Map(),
			settle: async () => {},
		},
		identity: {
			resolveDid: async () => {
				throw new Error("no identity in tests");
			},
			resolveVerifiedHandle: async () => {
				throw new Error("no identity in tests");
			},
			resolveVerifiedHandles: async () => {
				throw new Error("no identity in tests");
			},
		},
		log: { warn: () => {}, info: () => {} },
	} as unknown as AppContext;

	actors = new ActorViews(ctx);
	channels = new ChannelViews(ctx, actors);
	threads = new ThreadViews(ctx, channels);

	await database.db.insert(database.tables.communities).values({
		did: COMMUNITY,
		name: "Test Community",
		labelers: [],
		profileSpace: "at://community/profile",
		configSpace: "at://community/configuration",
		membersSpace: "at://community/members",
		moderationSpace: "at://community/moderation",
		indexedAt: NOW,
	});

	await database.db.insert(database.tables.channels).values({
		space: SPACE,
		community: COMMUNITY,
		spaceType: SPACE_TYPES.channelText,
		skey: CHANNEL_SKEY,
		name: "general",
	});
};

export const closeThreadFixture = async () => {
	await database.destroy();
};
