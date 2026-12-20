import { preferencesSpace, SELF } from "@colibri-social/lexicons";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyChange, type SpaceChange } from "./apply.js";
import {
	COMMUNITY,
	closeProjectionFixture,
	database,
	deps,
	EMOJI_URI,
	MEMBER,
	NOW,
	openProjectionFixture,
	put,
	THREAD,
} from "./apply-test-helpers.js";

beforeEach(openProjectionFixture);
afterEach(closeProjectionFixture);

describe("personal preferences", () => {
	const personal = preferencesSpace(MEMBER);

	const remove = (collection: string, rkey: string): SpaceChange => {
		return {
			space: personal,
			author: MEMBER,
			puts: [],
			deletes: [{ collection, rkey }],
		};
	};

	const settingsRow = async () => {
		const [row] = await database.db
			.select()
			.from(database.tables.actorSettings)
			.where(eq(database.tables.actorSettings.did, MEMBER));

		return row;
	};

	it("projects a thread mute as the thread's space reference", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.mute", "3lkmute3", {
				$type: "social.colibri.beta.actor.mute",
				subject: { $type: "social.colibri.beta.actor.defs#mutedThread", thread: THREAD },
				createdAt: NOW,
			}),
		);

		const [row] = await database.db.select().from(database.tables.mutes);

		expect(row?.subject).toBe(THREAD);
	});

	it("projects client preferences next to the settings without touching them", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.settings", SELF, {
				$type: "social.colibri.beta.actor.settings",
				notificationLevel: "nothing",
			}),
		);

		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.clientPreferences", SELF, {
				$type: "social.colibri.beta.actor.clientPreferences",
				controls: {
					$type: "social.colibri.beta.actor.defs#controls",
					swipeLeftAction: "reply",
					doubleTapEnabled: true,
					doubleTapReactionCustomEmoji: EMOJI_URI,
				},
				theme: "light",
				errorReports: false,
				developerMode: true,
				recordExplorer: "atprotoAt",
				hideModeratedMessages: true,
				inboxPresentation: "modal",
				soundVolume: 40,
				soundVolumes: { ping: 25, video: 60 },
				quietLargeSpaces: false,
				reduceMotion: "on",
				timeFormat: "24h",
				dateFormat: "iso",
				experiments: ["light-mode-v1"],
				dismissedLegacyCommunities: ["did:plc:legacyxxxxxxxxxxxxxxxxxxx"],
			}),
		);

		const row = await settingsRow();

		expect(row?.notificationLevel).toBe("nothing");

		expect(row?.clientPreferences).toEqual({
			controls: {
				swipeLeftAction: "reply",
				doubleTapEnabled: true,
				doubleTapReactionCustomEmoji: EMOJI_URI,
			},
			theme: "light",
			errorReports: false,
			developerMode: true,
			recordExplorer: "atprotoAt",
			hideModeratedMessages: true,
			inboxPresentation: "modal",
			soundVolume: 40,
			soundVolumes: { ping: 25, video: 60 },
			quietLargeSpaces: false,
			reduceMotion: "on",
			timeFormat: "24h",
			dateFormat: "iso",
			experiments: ["light-mode-v1"],
			dismissedLegacyCommunities: ["did:plc:legacyxxxxxxxxxxxxxxxxxxx"],
		});
	});

	it("keeps client preferences when the settings record is deleted", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.clientPreferences", SELF, {
				$type: "social.colibri.beta.actor.clientPreferences",
				messagePreviews: false,
			}),
		);

		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.settings", SELF, {
				$type: "social.colibri.beta.actor.settings",
				shareActivity: true,
			}),
		);

		await applyChange(deps, remove("social.colibri.beta.actor.settings", SELF));

		const row = await settingsRow();

		expect(row?.shareActivity).toBe(false);
		expect(row?.clientPreferences).toEqual({ messagePreviews: false });
	});

	it("projects the emoji pack order and clears it on delete", async () => {
		const order = [
			"at://did:plc:member/social.colibri.beta.emoji.pack/3lkownpack11",
			"at://did:plc:other/social.colibri.beta.emoji.pack/3lkfollowed1",
		];

		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.settings", SELF, {
				$type: "social.colibri.beta.actor.settings",
				emojiPackOrder: order,
			}),
		);

		expect((await settingsRow())?.emojiPackOrder).toEqual(order);

		await applyChange(deps, remove("social.colibri.beta.actor.settings", SELF));

		expect((await settingsRow())?.emojiPackOrder).toEqual([]);
	});

	it("projects composer state and clears it on delete", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.composerState", SELF, {
				$type: "social.colibri.beta.actor.composerState",
				emojiUsage: [{ emoji: "🐦", count: 3, lastUsed: NOW }],
				skinTone: 2,
				recentGifs: [
					{
						$type: "social.colibri.beta.embed.defs#gifView",
						id: "https://cdn.test/bird.gif",
						url: "https://cdn.test/bird.gif",
						previewUrl: "https://cdn.test/bird-small.gif",
						width: 200,
						height: 100,
					},
				],
			}),
		);

		expect((await settingsRow())?.composerState).toEqual({
			emojiUsage: [{ emoji: "🐦", count: 3, lastUsed: NOW }],
			skinTone: 2,
			recentGifs: [
				{
					id: "https://cdn.test/bird.gif",
					url: "https://cdn.test/bird.gif",
					previewUrl: "https://cdn.test/bird-small.gif",
					width: 200,
					height: 100,
				},
			],
		});

		await applyChange(deps, remove("social.colibri.beta.actor.composerState", SELF));
		expect((await settingsRow())?.composerState).toEqual({});
	});

	it("projects a Space notification level keyed by the community and removes it on delete", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.spaceNotification", COMMUNITY, {
				$type: "social.colibri.beta.actor.spaceNotification",
				level: "mentionsAndReplies",
				createdAt: NOW,
			}),
		);

		expect(await database.db.select().from(database.tables.spaceNotifications)).toEqual([
			{ did: MEMBER, community: COMMUNITY, level: "mentionsAndReplies" },
		]);

		await applyChange(deps, remove("social.colibri.beta.actor.spaceNotification", COMMUNITY));
		expect(await database.db.select().from(database.tables.spaceNotifications)).toEqual([]);
	});

	it("refuses a Space notification level whose key is not a DID", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.spaceNotification", "3lknotadid", {
				$type: "social.colibri.beta.actor.spaceNotification",
				level: "nothing",
				createdAt: NOW,
			}),
		);

		expect(await database.db.select().from(database.tables.spaceNotifications)).toEqual([]);
	});

	it("projects a Space moderation option keyed by the community and removes it on delete", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.spaceModeration", COMMUNITY, {
				$type: "social.colibri.beta.actor.spaceModeration",
				hideModeratedMessages: true,
				createdAt: NOW,
			}),
		);

		expect(await database.db.select().from(database.tables.spaceModerations)).toEqual([
			{ did: MEMBER, community: COMMUNITY, hideModeratedMessages: true },
		]);

		await applyChange(deps, remove("social.colibri.beta.actor.spaceModeration", COMMUNITY));
		expect(await database.db.select().from(database.tables.spaceModerations)).toEqual([]);
	});

	it("projects a remote Space keyed by the community and removes it on delete", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.remoteSpace", COMMUNITY, {
				$type: "social.colibri.beta.actor.remoteSpace",
				managingApp: "did:web:other.example",
				joinedAt: NOW,
			}),
		);

		expect(await database.db.select().from(database.tables.remoteSpaces)).toEqual([
			{ did: MEMBER, community: COMMUNITY, managingApp: "did:web:other.example", joinedAt: NOW },
		]);

		await applyChange(deps, remove("social.colibri.beta.actor.remoteSpace", COMMUNITY));
		expect(await database.db.select().from(database.tables.remoteSpaces)).toEqual([]);
	});

	it("refuses a remote Space whose key is not a DID", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.remoteSpace", "3lknotadid", {
				$type: "social.colibri.beta.actor.remoteSpace",
				managingApp: "did:web:other.example",
				joinedAt: NOW,
			}),
		);

		expect(await database.db.select().from(database.tables.remoteSpaces)).toEqual([]);
	});
});
