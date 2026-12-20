import { l } from "@atproto/lex-schema";
import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { CommunityLoader } from "@colibri-social/community";
import { preferencesSpace, social } from "@colibri-social/lexicons";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { silentAnnouncer } from "../announce.js";
import type { AppContext } from "../context.js";
import {
	handleDeleteAccount,
	handleGrantSpaceAccess,
	handlePutBlocks,
	handlePutMutes,
	handlePutSettings,
	handlePutSpaceModeration,
	handlePutSpaceNotification,
	handleSetStatus,
} from "./actor-write.js";

const NOW = "2026-08-23T00:00:00.000Z";

const CALLER = "did:plc:callerxxxxxxxxxxxxxxxxxxxxxx";
const OTHER = "did:plc:otherxxxxxxxxxxxxxxxxxxxxxxx";
const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
const CHANNEL = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3lkchannel001` as const;
const MUTED_ACTOR = "social.colibri.beta.actor.defs#mutedActor" as const;
const MUTED_CHANNEL = "social.colibri.beta.actor.defs#mutedChannel" as const;
const THREAD = `at:space/${COMMUNITY}/social.colibri.beta.channel.thread/3lkthread0001` as const;

const OTHER_THREAD =
	`at:space/${COMMUNITY}/social.colibri.beta.channel.thread/3lkthread0002` as const;

const LATER = "2026-08-23T01:00:00.000Z";

let database: TestDatabase;
let ctx: AppContext;

beforeEach(async () => {
	database = await openTestDatabase();

	const loader = new CommunityLoader({ db: database.db, tables: database.tables });

	ctx = {
		announce: silentAnnouncer,
		config: {
			PUBLIC_URL: "https://appview.test",
			SIGNING_KEY: "abcdef0123456789",
			pushProviders: [],
		},
		database,
		log: { warn: () => undefined, debug: () => undefined },
		loader,
		voice: null,
		hosts: { hostFor: async () => "https://pds.test" },
		sync: { notifyWrite: () => undefined },
		spaceCredentials: {
			acquireWith: async () => {
				throw new Error("acquireWith should not be called for an unauthorized space");
			},
		},
	} as unknown as AppContext;
});

afterEach(async () => {
	await database.destroy();
});

describe("grantSpaceAccess", () => {
	it("refuses a space whose authority is not the caller", async () => {
		const otherSpace = preferencesSpace(OTHER);

		await expect(
			handleGrantSpaceAccess(ctx, CALLER, { space: otherSpace, delegationToken: "token" }),
		).rejects.toMatchObject({ customErrorName: "NotAuthorized" });
	});
});

const GIF = {
	id: "https://cdn.test/from-a-chat-message.gif",
	url: "https://cdn.test/from-a-chat-message.gif",
	previewUrl: "https://cdn.test/from-a-chat-message-small.gif",
	width: 320,
	height: 240,
	title: "a cat",
} as const;

describe("putSettings", () => {
	it("stores a favourited GIF whole, so it renders without a provider lookup", async () => {
		const result = await handlePutSettings(ctx, CALLER, { gifFavorites: [{ ...GIF }] });

		expect(result.preferences.gifFavorites).toEqual([GIF]);

		const [row] = await database.db
			.select()
			.from(database.tables.actorSettings)
			.where(eq(database.tables.actorSettings.did, CALLER));

		expect(row?.gifFavorites).toEqual([GIF]);
	});

	it("keeps the video of a favourited video GIF", async () => {
		const video = {
			id: "https://tenor.com/view/cat-gif-123",
			url: "https://tenor.com/view/cat-gif-123",
			previewUrl: "https://media.tenor.com/cat-poster.png",
			width: 498,
			height: 280,
			videoUrl: "https://media.tenor.com/cat.mp4",
			mimeType: "video/mp4",
		} as const;

		const result = await handlePutSettings(ctx, CALLER, { gifFavorites: [{ ...video }] });

		expect(result.preferences.gifFavorites).toEqual([video]);

		const [row] = await database.db
			.select()
			.from(database.tables.actorSettings)
			.where(eq(database.tables.actorSettings.did, CALLER));

		expect(row?.gifFavorites).toEqual([video]);
	});

	it("keeps the record's $type out of the stored favourite", async () => {
		await handlePutSettings(ctx, CALLER, {
			gifFavorites: [{ ...GIF, $type: "social.colibri.beta.embed.defs#gifView" as const }],
		});

		const [row] = await database.db
			.select()
			.from(database.tables.actorSettings)
			.where(eq(database.tables.actorSettings.did, CALLER));

		expect(row?.gifFavorites?.[0]).not.toHaveProperty("$type");
	});

	it("leaves the favourites alone when the field is absent", async () => {
		await handlePutSettings(ctx, CALLER, { gifFavorites: [{ ...GIF }] });

		const result = await handlePutSettings(ctx, CALLER, {
			notificationLevel: "mentionsAndReplies",
		});

		expect(result.preferences.notificationLevel).toBe("mentionsAndReplies");
		expect(result.preferences.gifFavorites).toEqual([GIF]);
	});

	it("stores the emoji pack order and keeps it when the field is absent", async () => {
		const order = [
			"at://did:plc:caller/social.colibri.beta.emoji.pack/3lkownpack11",
			"at://did:plc:other/social.colibri.beta.emoji.pack/3lkfollowed1",
		];

		const stored = await handlePutSettings(ctx, CALLER, { emojiPackOrder: order });

		expect(stored.preferences.emojiPackOrder).toEqual(order);

		const kept = await handlePutSettings(ctx, CALLER, {
			notificationLevel: "nothing",
		});

		expect(kept.preferences.emojiPackOrder).toEqual(order);
	});

	it("reports an empty emoji pack order before one is set", async () => {
		const result = await handlePutSettings(ctx, CALLER, {});

		expect(result.preferences.emojiPackOrder).toEqual([]);
	});

	it("does not share what someone is listening to until they ask for it", async () => {
		const result = await handlePutSettings(ctx, CALLER, {});

		expect(result.preferences.shareActivity).toBe(false);
	});

	it("records that the caller wants their listening shared", async () => {
		const result = await handlePutSettings(ctx, CALLER, { shareActivity: true });

		expect(result.preferences.shareActivity).toBe(true);

		const [row] = await database.db
			.select()
			.from(database.tables.actorSettings)
			.where(eq(database.tables.actorSettings.did, CALLER));

		expect(row?.shareActivity).toBe(true);
	});

	it("leaves sharing alone when the field is absent", async () => {
		await handlePutSettings(ctx, CALLER, { shareActivity: true });

		const result = await handlePutSettings(ctx, CALLER, {
			notificationLevel: "mentionsAndReplies",
		});

		expect(result.preferences.shareActivity).toBe(true);
	});

	it("drops a stored activity when the caller stops sharing", async () => {
		await handlePutSettings(ctx, CALLER, { shareActivity: true });

		await database.db.insert(database.tables.actorActivity).values({
			did: CALLER,
			kind: "listening",
			title: "Sick Like You",
			source: "teal.fm",
			updatedAt: NOW,
		});

		await handlePutSettings(ctx, CALLER, { shareActivity: false });

		const rows = await database.db
			.select()
			.from(database.tables.actorActivity)
			.where(eq(database.tables.actorActivity.did, CALLER));

		expect(rows).toEqual([]);
	});

	it("shows every listening source until the caller picks one", async () => {
		const result = await handlePutSettings(ctx, CALLER, {});

		expect(result.preferences.listeningSource).toBe("all");
	});

	it("records the preferred listening source and keeps it when the field is absent", async () => {
		await handlePutSettings(ctx, CALLER, { listeningSource: "atradio.fm" });

		const result = await handlePutSettings(ctx, CALLER, { shareActivity: true });

		expect(result.preferences.listeningSource).toBe("atradio.fm");
	});

	it("rejects an unknown listening source", async () => {
		await expect(
			handlePutSettings(ctx, CALLER, { listeningSource: "spotify.com" }),
		).rejects.toThrow("unknown listening source 'spotify.com'");
	});
});

const asPreferencesOutput = (body: unknown): void => {
	const { output } = l.getMain(social.colibri.beta.actor.putSettings);
	const result = output.schema.safeValidate(body);

	if (!result.success) throw new Error(result.reason.message);
};

describe("putSettings client state", () => {
	it("accepts the nothing level", async () => {
		const result = await handlePutSettings(ctx, CALLER, { notificationLevel: "nothing" });

		expect(result.preferences.notificationLevel).toBe("nothing");
	});

	it("rejects an unknown level", async () => {
		await expect(
			handlePutSettings(ctx, CALLER, { notificationLevel: "loud" }),
		).rejects.toMatchObject({ customErrorName: "InvalidRequest" });
	});

	it("stores the sound effects volume and returns it", async () => {
		const result = await handlePutSettings(ctx, CALLER, {
			clientPreferences: { theme: "dark", soundVolume: 35 },
		});

		expect(result.preferences.clientPreferences).toEqual({ theme: "dark", soundVolume: 35 });
		asPreferencesOutput(result);
	});

	it("stores the large Space notification toggle and returns it", async () => {
		const result = await handlePutSettings(ctx, CALLER, {
			clientPreferences: { quietLargeSpaces: false },
		});

		expect(result.preferences.clientPreferences).toEqual({
			quietLargeSpaces: false,
		});

		asPreferencesOutput(result);
	});

	it("stores the volume of each sound group and returns it", async () => {
		const result = await handlePutSettings(ctx, CALLER, {
			clientPreferences: { soundVolume: 70, soundVolumes: { ping: 20, mic: 0 } },
		});

		expect(result.preferences.clientPreferences).toEqual({
			soundVolume: 70,
			soundVolumes: { ping: 20, mic: 0 },
		});

		asPreferencesOutput(result);
	});

	it("replaces client preferences whole and keeps them across other updates", async () => {
		await handlePutSettings(ctx, CALLER, {
			clientPreferences: { theme: "dark", messagePreviews: false },
		});

		await handlePutSettings(ctx, CALLER, { clientPreferences: { theme: "light" } });

		const result = await handlePutSettings(ctx, CALLER, { shareActivity: true });

		expect(result.preferences.clientPreferences).toEqual({ theme: "light" });
		asPreferencesOutput(result);
	});

	it("keeps nested $type values out of stored client preferences", async () => {
		await handlePutSettings(ctx, CALLER, {
			clientPreferences: {
				controls: {
					$type: "social.colibri.beta.actor.defs#controls",
					doubleTapEnabled: true,
				},
			},
		});

		const [row] = await database.db
			.select()
			.from(database.tables.actorSettings)
			.where(eq(database.tables.actorSettings.did, CALLER));

		expect(row?.clientPreferences).toEqual({ controls: { doubleTapEnabled: true } });
	});

	it("stores composer state and answers with a view the lexicon accepts", async () => {
		const result = await handlePutSettings(ctx, CALLER, {
			composerState: {
				emojiUsage: [{ emoji: "🐦", count: 2, lastUsed: NOW }],
				skinTone: 3,
				recentGifs: [{ ...GIF }],
			},
		});

		expect(result.preferences.composerState).toEqual({
			emojiUsage: [{ emoji: "🐦", count: 2, lastUsed: NOW }],
			skinTone: 3,
			recentGifs: [GIF],
		});

		asPreferencesOutput(result);
	});

	it("answers with empty client state for a caller who never wrote any", async () => {
		const result = await handlePutSettings(ctx, CALLER, {});

		expect(result.preferences.clientPreferences).toEqual({});
		expect(result.preferences.composerState).toEqual({});
		expect(result.preferences.spaceNotifications).toEqual([]);
		expect(result.preferences.spaceModerations).toEqual([]);
		asPreferencesOutput(result);
	});
});

describe("putSpaceNotification", () => {
	it("sets, changes and removes a Space level", async () => {
		await handlePutSpaceNotification(ctx, CALLER, { community: COMMUNITY, level: "nothing" });

		const changed = await handlePutSpaceNotification(ctx, CALLER, {
			community: COMMUNITY,
			level: "mentionsAndReplies",
		});

		expect(changed.preferences.spaceNotifications).toEqual([
			{ community: COMMUNITY, level: "mentionsAndReplies" },
		]);

		asPreferencesOutput(changed);

		const removed = await handlePutSpaceNotification(ctx, CALLER, {
			community: COMMUNITY,
			removeLevel: true,
		});

		expect(removed.preferences.spaceNotifications).toEqual([]);
	});

	it("prefers level over removeLevel", async () => {
		const result = await handlePutSpaceNotification(ctx, CALLER, {
			community: COMMUNITY,
			level: "all",
			removeLevel: true,
		});

		expect(result.preferences.spaceNotifications).toEqual([{ community: COMMUNITY, level: "all" }]);
	});

	it("rejects a call with neither level nor removeLevel", async () => {
		await expect(
			handlePutSpaceNotification(ctx, CALLER, { community: COMMUNITY }),
		).rejects.toMatchObject({ customErrorName: "InvalidRequest" });
	});

	it("rejects an unknown level", async () => {
		await expect(
			handlePutSpaceNotification(ctx, CALLER, { community: COMMUNITY, level: "loud" }),
		).rejects.toMatchObject({ customErrorName: "InvalidRequest" });
	});

	it("touches only the caller's levels", async () => {
		await database.db
			.insert(database.tables.spaceNotifications)
			.values({ did: OTHER, community: COMMUNITY, level: "nothing" });

		await handlePutSpaceNotification(ctx, CALLER, { community: COMMUNITY, removeLevel: true });

		expect(await database.db.select().from(database.tables.spaceNotifications)).toEqual([
			{ did: OTHER, community: COMMUNITY, level: "nothing" },
		]);
	});
});

describe("putSpaceModeration", () => {
	it("sets, changes and removes a Space option", async () => {
		await handlePutSpaceModeration(ctx, CALLER, {
			community: COMMUNITY,
			hideModeratedMessages: true,
		});

		const changed = await handlePutSpaceModeration(ctx, CALLER, {
			community: COMMUNITY,
			hideModeratedMessages: false,
		});

		expect(changed.preferences.spaceModerations).toEqual([
			{ community: COMMUNITY, hideModeratedMessages: false },
		]);

		asPreferencesOutput(changed);

		const removed = await handlePutSpaceModeration(ctx, CALLER, {
			community: COMMUNITY,
			remove: true,
		});

		expect(removed.preferences.spaceModerations).toEqual([]);
	});

	it("prefers hideModeratedMessages over remove", async () => {
		const result = await handlePutSpaceModeration(ctx, CALLER, {
			community: COMMUNITY,
			hideModeratedMessages: true,
			remove: true,
		});

		expect(result.preferences.spaceModerations).toEqual([
			{ community: COMMUNITY, hideModeratedMessages: true },
		]);
	});

	it("rejects a call with neither hideModeratedMessages nor remove", async () => {
		await expect(
			handlePutSpaceModeration(ctx, CALLER, { community: COMMUNITY }),
		).rejects.toMatchObject({ customErrorName: "InvalidRequest" });
	});

	it("touches only the caller's options", async () => {
		await database.db
			.insert(database.tables.spaceModerations)
			.values({ did: OTHER, community: COMMUNITY, hideModeratedMessages: true });

		await handlePutSpaceModeration(ctx, CALLER, { community: COMMUNITY, remove: true });

		expect(await database.db.select().from(database.tables.spaceModerations)).toEqual([
			{ did: OTHER, community: COMMUNITY, hideModeratedMessages: true },
		]);
	});
});

describe("putMutes", () => {
	it("writes only the caller's rows", async () => {
		await database.db.insert(database.tables.mutes).values({
			did: OTHER,
			rkey: "3lkother00001",
			subject: COMMUNITY,
			createdAt: NOW,
		});

		const result = await handlePutMutes(ctx, CALLER, {
			mutes: [{ subject: { $type: MUTED_ACTOR, did: COMMUNITY }, createdAt: NOW }],
		});

		expect(result.preferences.mutes).toHaveLength(1);
		expect(result.preferences.mutes[0]?.subject).toEqual({ $type: MUTED_ACTOR, did: COMMUNITY });

		const allRows = await database.db.select().from(database.tables.mutes);

		expect(allRows.filter((row) => row.did === OTHER)).toHaveLength(1);
		expect(allRows.filter((row) => row.did === CALLER)).toHaveLength(1);
	});

	it("stores a channel mute as its space reference and reads it back as one", async () => {
		const result = await handlePutMutes(ctx, CALLER, {
			mutes: [
				{ subject: { $type: MUTED_CHANNEL, channel: CHANNEL }, createdAt: NOW },
				{ subject: { $type: MUTED_ACTOR, did: COMMUNITY }, createdAt: NOW },
			],
		});

		expect(result.preferences.mutes.map((mute) => mute.subject)).toEqual([
			{ $type: MUTED_CHANNEL, channel: CHANNEL },
			{ $type: MUTED_ACTOR, did: COMMUNITY },
		]);

		const rows = await database.db.select().from(database.tables.mutes);

		expect(rows.map((row) => row.subject).sort()).toEqual([CHANNEL, COMMUNITY].sort());
	});

	it("keeps the rkey a repo sync already recorded for a subject", async () => {
		await database.db.insert(database.tables.mutes).values({
			did: CALLER,
			rkey: "3lkfromrepo01",
			subject: COMMUNITY,
			createdAt: NOW,
		});

		await handlePutMutes(ctx, CALLER, {
			mutes: [
				{ subject: { $type: MUTED_ACTOR, did: COMMUNITY }, createdAt: NOW },
				{ subject: { $type: MUTED_CHANNEL, channel: CHANNEL }, createdAt: NOW },
			],
		});

		const rows = await database.db
			.select()
			.from(database.tables.mutes)
			.where(eq(database.tables.mutes.did, CALLER));

		expect(rows).toHaveLength(2);
		expect(rows.find((row) => row.subject === COMMUNITY)?.rkey).toBe("3lkfromrepo01");
	});

	it("drops subjects the caller no longer mutes", async () => {
		await handlePutMutes(ctx, CALLER, {
			mutes: [
				{ subject: { $type: MUTED_ACTOR, did: COMMUNITY }, createdAt: NOW },
				{ subject: { $type: MUTED_CHANNEL, channel: CHANNEL }, createdAt: NOW },
			],
		});

		const result = await handlePutMutes(ctx, CALLER, {
			mutes: [{ subject: { $type: MUTED_CHANNEL, channel: CHANNEL }, createdAt: NOW }],
		});

		expect(result.preferences.mutes.map((mute) => mute.subject)).toEqual([
			{ $type: MUTED_CHANNEL, channel: CHANNEL },
		]);

		const rows = await database.db
			.select()
			.from(database.tables.mutes)
			.where(eq(database.tables.mutes.did, CALLER));

		expect(rows.map((row) => row.subject)).toEqual([CHANNEL]);
	});
});

describe("putBlocks", () => {
	it("stores the caller's blocks and answers with them", async () => {
		const result = await handlePutBlocks(ctx, CALLER, {
			blocks: [{ subject: OTHER, createdAt: NOW }],
		});

		expect(result.preferences.blocks).toEqual([{ subject: OTHER, createdAt: NOW }]);

		const rows = await database.db.select().from(database.tables.blocks);

		expect(rows.map((row) => [row.did, row.subject])).toEqual([[CALLER, OTHER]]);
	});

	it("replaces the whole list and leaves other users alone", async () => {
		await database.db.insert(database.tables.blocks).values({
			did: OTHER,
			rkey: "3lkotherblock",
			subject: CALLER,
			createdAt: NOW,
		});

		await handlePutBlocks(ctx, CALLER, {
			blocks: [
				{ subject: OTHER, createdAt: NOW },
				{ subject: COMMUNITY, createdAt: NOW },
			],
		});

		const result = await handlePutBlocks(ctx, CALLER, {
			blocks: [{ subject: COMMUNITY, createdAt: LATER }],
		});

		expect(result.preferences.blocks).toEqual([{ subject: COMMUNITY, createdAt: LATER }]);

		const rows = await database.db.select().from(database.tables.blocks);

		expect(rows.filter((row) => row.did === OTHER)).toHaveLength(1);
	});

	it("keeps the rkey a repo sync already recorded for a subject", async () => {
		await database.db.insert(database.tables.blocks).values({
			did: CALLER,
			rkey: "3lkfromrepo01",
			subject: OTHER,
			createdAt: NOW,
		});

		await handlePutBlocks(ctx, CALLER, { blocks: [{ subject: OTHER, createdAt: NOW }] });

		const [row] = await database.db.select().from(database.tables.blocks);

		expect(row?.rkey).toBe("3lkfromrepo01");
	});

	it("ignores a block of the caller's own account", async () => {
		const result = await handlePutBlocks(ctx, CALLER, {
			blocks: [{ subject: CALLER, createdAt: NOW }],
		});

		expect(result.preferences.blocks).toEqual([]);
	});
});

describe("putMutes left threads", () => {
	const pingCaller = (space: string, indexedAt: string, kind: "mention" | "reply" | "message") => {
		return database.db.insert(database.tables.notifications).values({
			id: `${kind}-${indexedAt}`,
			recipient: CALLER,
			kind,
			community: COMMUNITY,
			space,
			author: OTHER,
			messageAuthor: OTHER,
			messageRkey: "3lkmessage001",
			mentionRole: null,
			indexedAt,
			seenAt: null,
		});
	};

	it("stores the caller's left threads and answers with them", async () => {
		const result = await handlePutMutes(ctx, CALLER, {
			leftThreads: [{ thread: THREAD, leftAt: NOW }],
		});

		expect(result.preferences.leftThreads).toEqual([{ thread: THREAD, leftAt: NOW }]);
		asPreferencesOutput(result);
	});

	it("replaces the whole list and leaves other users alone", async () => {
		await database.db
			.insert(database.tables.leftThreads)
			.values({ did: OTHER, space: THREAD, leftAt: NOW });

		await handlePutMutes(ctx, CALLER, {
			leftThreads: [
				{ thread: THREAD, leftAt: NOW },
				{ thread: OTHER_THREAD, leftAt: NOW },
			],
		});

		const result = await handlePutMutes(ctx, CALLER, {
			leftThreads: [{ thread: OTHER_THREAD, leftAt: LATER }],
		});

		expect(result.preferences.leftThreads).toEqual([{ thread: OTHER_THREAD, leftAt: LATER }]);

		const rows = await database.db.select().from(database.tables.leftThreads);

		expect(rows.filter((row) => row.did === OTHER)).toHaveLength(1);
	});

	it("drops a thread where someone pinged the caller after they left", async () => {
		await pingCaller(THREAD, LATER, "mention");
		await pingCaller(OTHER_THREAD, LATER, "message");

		const result = await handlePutMutes(ctx, CALLER, {
			leftThreads: [
				{ thread: THREAD, leftAt: NOW },
				{ thread: OTHER_THREAD, leftAt: NOW },
			],
		});

		expect(result.preferences.leftThreads).toEqual([{ thread: OTHER_THREAD, leftAt: NOW }]);
	});

	it("keeps a thread whose pings all came before the caller left", async () => {
		await pingCaller(THREAD, NOW, "reply");

		const result = await handlePutMutes(ctx, CALLER, {
			leftThreads: [{ thread: THREAD, leftAt: LATER }],
		});

		expect(result.preferences.leftThreads).toEqual([{ thread: THREAD, leftAt: LATER }]);
	});

	it("keeps the left threads when a push carries only mutes, and the mutes when it carries only left threads", async () => {
		await handlePutMutes(ctx, CALLER, {
			mutes: [{ subject: { $type: MUTED_ACTOR, did: COMMUNITY }, createdAt: NOW }],
			leftThreads: [{ thread: THREAD, leftAt: NOW }],
		});

		const afterMutes = await handlePutMutes(ctx, CALLER, { mutes: [] });

		expect(afterMutes.preferences.leftThreads).toEqual([{ thread: THREAD, leftAt: NOW }]);

		await handlePutMutes(ctx, CALLER, {
			mutes: [{ subject: { $type: MUTED_ACTOR, did: COMMUNITY }, createdAt: NOW }],
		});

		const afterLeft = await handlePutMutes(ctx, CALLER, { leftThreads: [] });

		expect(afterLeft.preferences.leftThreads).toEqual([]);
		expect(afterLeft.preferences.mutes).toHaveLength(1);
	});

	it("writes nothing when a left thread is not a thread", async () => {
		await expect(
			handlePutMutes(ctx, CALLER, {
				mutes: [{ subject: { $type: MUTED_ACTOR, did: COMMUNITY }, createdAt: NOW }],
				leftThreads: [{ thread: CHANNEL, leftAt: NOW }],
			}),
		).rejects.toMatchObject({ customErrorName: "InvalidRequest" });

		expect(await database.db.select().from(database.tables.mutes)).toEqual([]);
	});

	it("rejects a space that is not a thread", async () => {
		await expect(
			handlePutMutes(ctx, CALLER, { leftThreads: [{ thread: CHANNEL, leftAt: NOW }] }),
		).rejects.toMatchObject({ customErrorName: "InvalidRequest" });
	});
});

describe("deleteAccount", () => {
	it("refuses a sole owner of a protected role", async () => {
		await database.db.insert(database.tables.roles).values({
			community: COMMUNITY,
			rkey: "3lkowner00001",
			name: "Owner",
			color: null,
			permissions: [],
			position: 0,
			hoisted: false,
			mentionable: false,
			protected: true,
			channelOverrides: [],
		});

		await database.db.insert(database.tables.members).values({
			community: COMMUNITY,
			did: CALLER,
			roles: ["3lkowner00001"],
			joinedAt: NOW,
			nickname: null,
		});

		await expect(handleDeleteAccount(ctx, CALLER)).rejects.toMatchObject({
			customErrorName: "SoleOwnerOfCommunity",
		});
	});

	it("removes the caller's own rows when not a sole owner", async () => {
		await database.db.insert(database.tables.mutes).values({
			did: CALLER,
			rkey: "3lkcaller00001",
			subject: OTHER,
			createdAt: NOW,
		});

		await database.db.insert(database.tables.actorSettings).values({
			did: CALLER,
			notificationLevel: "all",
			communityOrder: [],
			gifFavorites: [],
		});

		const result = await handleDeleteAccount(ctx, CALLER);

		expect(result.deleted).toBeGreaterThanOrEqual(2);

		const remainingMutes = await database.db
			.select()
			.from(database.tables.mutes)
			.where(eq(database.tables.mutes.did, CALLER));

		expect(remainingMutes).toHaveLength(0);
	});

	it("removes the caller's Space notification levels", async () => {
		await database.db
			.insert(database.tables.spaceNotifications)
			.values({ did: CALLER, community: COMMUNITY, level: "nothing" });

		await handleDeleteAccount(ctx, CALLER);

		expect(await database.db.select().from(database.tables.spaceNotifications)).toEqual([]);
	});

	it("removes the caller's left threads", async () => {
		await database.db
			.insert(database.tables.leftThreads)
			.values({ did: CALLER, space: THREAD, leftAt: NOW });

		await handleDeleteAccount(ctx, CALLER);

		expect(await database.db.select().from(database.tables.leftThreads)).toEqual([]);
	});

	it("removes the caller's Space moderation options", async () => {
		await database.db
			.insert(database.tables.spaceModerations)
			.values({ did: CALLER, community: COMMUNITY, hideModeratedMessages: true });

		await handleDeleteAccount(ctx, CALLER);

		expect(await database.db.select().from(database.tables.spaceModerations)).toEqual([]);
	});
});

describe("setStatus", () => {
	const asSetStatusOutput = (body: unknown): void => {
		const { output } = l.getMain(social.colibri.beta.actor.setStatus);
		const result = output.schema.safeValidate(body);

		if (!result.success) throw new Error(result.reason.message);
	};

	const shares = () => {
		return database.db
			.insert(database.tables.actorSettings)
			.values({ did: CALLER, shareActivity: true });
	};

	const storeActivity = async (source: string, kind: "listening" | "playing") => {
		await database.db.insert(database.tables.actorActivity).values({
			did: CALLER,
			kind,
			title: kind === "playing" ? "Wuthering Waves" : "The Diary of Jane",
			subtitle: null,
			detail: null,
			imageUrl: null,
			linkUri: null,
			startedAt: NOW,
			endsAt: "2099-01-01T00:00:00.000Z",
			source,
			updatedAt: NOW,
		});
	};

	it("answers with a presence the lexicon accepts", async () => {
		await shares();
		await storeActivity("atmosphere.games", "playing");
		await storeActivity("teal.fm", "listening");

		await database.db
			.insert(database.tables.userPresence)
			.values({ did: CALLER, derivedState: "online", updatedAt: NOW });

		const body = await handleSetStatus(ctx, CALLER, { text: "back in a bit", onlineState: "away" });

		asSetStatusOutput(body);

		expect(body.presence.activities?.map((activity) => activity.source)).toEqual([
			"atmosphere.games",
			"teal.fm",
		]);
	});

	it("accepts a 64 byte status text", async () => {
		const text = "a".repeat(64);
		const body = await handleSetStatus(ctx, CALLER, { text });

		asSetStatusOutput(body);
		expect(body.presence.status?.text).toBe(text);
	});

	it("stores an expiry and keeps it across partial updates", async () => {
		const expiresAt = new Date(Date.now() + 3_600_000).toISOString();

		await handleSetStatus(ctx, CALLER, { text: "in a meeting", expiresAt });

		const body = await handleSetStatus(ctx, CALLER, { emoji: "📅" });

		asSetStatusOutput(body);
		expect(body.presence.status).toMatchObject({ text: "in a meeting", emoji: "📅", expiresAt });
	});

	it("removes the expiry with removeExpiresAt", async () => {
		const expiresAt = new Date(Date.now() + 3_600_000).toISOString();

		await handleSetStatus(ctx, CALLER, { text: "in a meeting", expiresAt });

		const body = await handleSetStatus(ctx, CALLER, { removeExpiresAt: true });

		expect(body.presence.status?.text).toBe("in a meeting");
		expect(body.presence.status?.expiresAt).toBeUndefined();
	});

	it("prefers expiresAt over removeExpiresAt", async () => {
		const expiresAt = new Date(Date.now() + 3_600_000).toISOString();

		const body = await handleSetStatus(ctx, CALLER, {
			text: "in a meeting",
			expiresAt,
			removeExpiresAt: true,
		});

		expect(body.presence.status?.expiresAt).toBe(expiresAt);
	});

	it("omits a status whose expiry has passed", async () => {
		const body = await handleSetStatus(ctx, CALLER, {
			text: "gone",
			expiresAt: new Date(Date.now() - 1000).toISOString(),
		});

		asSetStatusOutput(body);
		expect(body.presence.status).toBeUndefined();
	});

	const EMOJI_URI = "at://did:plc:emojiaaaaaaaaaaaaaaaaaaaaa/blue.moji.collection.item/3lkemoji";

	it("keeps an emoji-only status", async () => {
		const body = await handleSetStatus(ctx, CALLER, { text: "", emoji: "🍜" });

		asSetStatusOutput(body);
		expect(body.presence.status).toMatchObject({ text: "", emoji: "🍜" });
	});

	it("stores a custom emoji and keeps it across partial updates", async () => {
		await handleSetStatus(ctx, CALLER, { customEmoji: { uri: EMOJI_URI } });

		const body = await handleSetStatus(ctx, CALLER, { text: "cooking" });

		asSetStatusOutput(body);

		expect(body.presence.status).toMatchObject({
			text: "cooking",
			customEmoji: { uri: EMOJI_URI },
		});
	});

	it("removes the custom emoji with removeCustomEmoji", async () => {
		await handleSetStatus(ctx, CALLER, { text: "cooking", customEmoji: { uri: EMOJI_URI } });

		const body = await handleSetStatus(ctx, CALLER, { emoji: "🍳", removeCustomEmoji: true });

		expect(body.presence.status?.customEmoji).toBeUndefined();
		expect(body.presence.status?.emoji).toBe("🍳");
	});

	it("clears the whole status when text and both emoji are cleared", async () => {
		await handleSetStatus(ctx, CALLER, { text: "cooking", customEmoji: { uri: EMOJI_URI } });

		const body = await handleSetStatus(ctx, CALLER, {
			text: "",
			emoji: "",
			removeCustomEmoji: true,
		});

		expect(body.presence.status).toBeUndefined();
	});

	it("rejects a custom emoji that is not an emoji record", async () => {
		await expect(
			handleSetStatus(ctx, CALLER, {
				customEmoji: { uri: "at://did:plc:emojiaaaaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/3lk" },
			}),
		).rejects.toThrow(/not an emoji record/);

		await expect(
			handleSetStatus(ctx, CALLER, {
				customEmoji: { uri: "at://did:plc:emojiaaaaaaaaaaaaaaaaaaaaa/blue.moji.collection.item" },
			}),
		).rejects.toThrow(/not an emoji record/);
	});

	it("stores showWhileOffline and keeps it across partial updates", async () => {
		await handleSetStatus(ctx, CALLER, { text: "travelling", showWhileOffline: true });

		const kept = await handleSetStatus(ctx, CALLER, { emoji: "✈️" });

		expect(kept.presence.status?.showWhileOffline).toBe(true);

		const cleared = await handleSetStatus(ctx, CALLER, { showWhileOffline: false });

		expect(cleared.presence.status?.showWhileOffline).toBe(false);
	});
});
