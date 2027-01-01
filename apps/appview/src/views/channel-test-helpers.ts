import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { CommunityLoader } from "@colibri-social/community";
import {
	COLLECTIONS,
	channelSpace,
	LABEL_VALUES,
	SPACE_TYPES,
	type social,
	threadSpace,
} from "@colibri-social/lexicons";
import { nextTid } from "@colibri-social/space";
import type { AppContext } from "../context.js";
import { ActorViews } from "./actor.js";
import { ChannelViews } from "./channel.js";

export const COMMUNITY = "did:plc:2hnjxkqm6bpuvvpjbztkxxxx";
export const AUTHOR_A = "did:plc:7fkdlwjqmzcuvvpjbztkaaaa";
export const AUTHOR_B = "did:plc:7fkdlwjqmzcuvvpjbztkbbbb";
export const LABELER = "did:plc:labelerlabelerlabelerlabl";
export const OTHER_LABELER = "did:plc:notallowednotallowednota";
export const CHANNEL_SKEY = "3lkchanneltest0";
export const SPACE = channelSpace(COMMUNITY, SPACE_TYPES.channelText, CHANNEL_SKEY);
export const THREAD_SKEY = "3lkthreadtest00";
export const THREAD = threadSpace(COMMUNITY, THREAD_SKEY);
export const SECOND_THREAD_SKEY = "3lkthreadtest01";
export const SECOND_THREAD = threadSpace(COMMUNITY, SECOND_THREAD_SKEY);
export const NOW = "2026-08-23T00:00:00.000Z";
export const ATTACHMENT_CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiibsojllbf5xhqzy6a";
export const VIEWER = "did:plc:viewerpreviews";

export let database: TestDatabase;
export let ctx: AppContext;
export let views: ChannelViews;

export type Parent = social.colibri.beta.channel.defs.MessageView["parent"];

export const asMessageView = (
	parent: Parent,
): social.colibri.beta.channel.defs.MessageView | undefined => {
	return parent?.$type === "social.colibri.beta.channel.defs#messageView"
		? (parent as social.colibri.beta.channel.defs.MessageView)
		: undefined;
};

export const asDeletedView = (
	parent: Parent,
): social.colibri.beta.channel.defs.DeletedMessageView | undefined => {
	return parent?.$type === "social.colibri.beta.channel.defs#deletedMessageView"
		? (parent as social.colibri.beta.channel.defs.DeletedMessageView)
		: undefined;
};

export const putLabel = async (
	subjectRkey: string,
	val: string,
	overrides: { src?: string; negated?: boolean; subjectDid?: string } = {},
) => {
	await database.db.insert(database.tables.labels).values({
		space: SPACE,
		src: overrides.src ?? LABELER,
		rkey: nextTid(),
		subjectDid: overrides.subjectDid ?? AUTHOR_A,
		subjectCollection: COLLECTIONS.message,
		subjectRkey,
		val,
		negated: overrides.negated ?? false,
		createdAt: NOW,
	});
};

export const putMovedLabel = async (
	subjectRkey: string,
	destination: string,
	batch: string,
	overrides: { space?: string; negated?: boolean } = {},
) => {
	await database.db.insert(database.tables.labels).values({
		space: overrides.space ?? SPACE,
		src: COMMUNITY,
		rkey: nextTid(),
		subjectDid: AUTHOR_A,
		subjectCollection: COLLECTIONS.message,
		subjectRkey,
		val: LABEL_VALUES.moved,
		negated: overrides.negated ?? false,
		destination,
		batch,
		createdAt: NOW,
	});
};

export const putThread = async (
	overrides: Partial<typeof database.tables.threads.$inferInsert> = {},
) => {
	await database.db.insert(database.tables.threads).values({
		space: THREAD,
		community: COMMUNITY,
		channel: SPACE,
		skey: THREAD_SKEY,
		name: "side conversation",
		createdBy: AUTHOR_A,
		createdAt: NOW,
		visibleToRoles: [],
		visibleToMembers: [],
		lastActivityAt: NOW,
		indexedAt: NOW,
		...overrides,
	});
};

export const putMessage = async (
	rkey: string,
	overrides: Partial<typeof database.tables.messages.$inferInsert> = {},
) => {
	await database.db.insert(database.tables.messages).values({
		space: SPACE,
		author: AUTHOR_A,
		rkey,
		placement: rkey,
		community: COMMUNITY,
		text: "hello",
		createdAt: NOW,
		fromLegacyRepo: false,
		indexedAt: NOW,
		...overrides,
	});
};

export const openChannelFixture = async () => {
	database = await openTestDatabase();

	ctx = {
		database,
		config: { PUBLIC_URL: "https://appview.test" },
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
	} as unknown as AppContext;

	views = new ChannelViews(ctx, new ActorViews(ctx));

	await database.db.insert(database.tables.communities).values({
		did: COMMUNITY,
		name: "Test Community",
		labelers: [LABELER],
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

export const closeChannelFixture = async () => {
	await database.destroy();
};
