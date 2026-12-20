import { preferencesSpace, SELF } from "@colibri-social/lexicons";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyChange } from "./apply.js";
import {
	COMMUNITY,
	closeProjectionFixture,
	database,
	deps,
	MEMBER,
	NOW,
	OUTSIDER,
	openProjectionFixture,
	put,
} from "./apply-test-helpers.js";

beforeEach(openProjectionFixture);
afterEach(closeProjectionFixture);

describe("personal spaces", () => {
	const personal = preferencesSpace(MEMBER);

	it("projects a mute from the owner's own space", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.mute", "3lkmute1", {
				$type: "social.colibri.beta.actor.mute",
				subject: { $type: "social.colibri.beta.actor.defs#mutedActor", did: OUTSIDER },
				createdAt: NOW,
			}),
		);

		const [row] = await database.db.select().from(database.tables.mutes);

		expect(row?.subject).toBe(OUTSIDER);
	});

	it("projects a block and removes it on delete", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.block", "3lkblock1", {
				$type: "social.colibri.beta.actor.block",
				subject: OUTSIDER,
				createdAt: NOW,
			}),
		);

		expect(await database.db.select().from(database.tables.blocks)).toEqual([
			{ did: MEMBER, rkey: "3lkblock1", subject: OUTSIDER, createdAt: NOW },
		]);

		await applyChange(deps, {
			space: personal,
			author: MEMBER,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.actor.block", rkey: "3lkblock1" }],
		});

		expect(await database.db.select().from(database.tables.blocks)).toEqual([]);
	});

	it("projects an emoji follow and removes it on delete", async () => {
		const subject = `at://${OUTSIDER}/blue.moji.packs.pack/3lkpack1`;

		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.emoji.follow", "3lkfollow1", {
				$type: "social.colibri.beta.emoji.follow",
				subject,
				createdAt: NOW,
			}),
		);

		const rows = await database.db.select().from(database.tables.emojiFollows);

		expect(rows).toEqual([
			{ follower: MEMBER, rkey: "3lkfollow1", subject, subjectOwner: OUTSIDER, createdAt: NOW },
		]);

		await applyChange(deps, {
			space: personal,
			author: MEMBER,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.emoji.follow", rkey: "3lkfollow1" }],
		});

		expect(await database.db.select().from(database.tables.emojiFollows)).toEqual([]);
	});

	it("ignores an emoji follow of the author's own repo", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.emoji.follow", "3lkfollow2", {
				$type: "social.colibri.beta.emoji.follow",
				subject: `at://${MEMBER}/blue.moji.collection.item/wave`,
				createdAt: NOW,
			}),
		);

		expect(await database.db.select().from(database.tables.emojiFollows)).toEqual([]);
	});

	it("projects a channel mute as its space reference", async () => {
		const channel = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3lkchan1`;

		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.mute", "3lkmute2", {
				$type: "social.colibri.beta.actor.mute",
				subject: { $type: "social.colibri.beta.actor.defs#mutedChannel", channel },
				createdAt: NOW,
			}),
		);

		const [row] = await database.db.select().from(database.tables.mutes);

		expect(row?.subject).toBe(channel);
	});

	it("adopts the repo's rkey for a subject an immediate push already inserted", async () => {
		await database.db.insert(database.tables.mutes).values({
			did: MEMBER,
			rkey: "3lkpushed0001",
			subject: OUTSIDER,
			createdAt: NOW,
		});

		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.mute", "3lkfromrepo1", {
				$type: "social.colibri.beta.actor.mute",
				subject: { $type: "social.colibri.beta.actor.defs#mutedActor", did: OUTSIDER },
				createdAt: NOW,
			}),
		);

		const rows = await database.db.select().from(database.tables.mutes);

		expect(rows).toHaveLength(1);
		expect(rows[0]?.rkey).toBe("3lkfromrepo1");
	});

	it("projects a favourited GIF as the whole view the picker renders", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.actor.settings", SELF, {
				$type: "social.colibri.beta.actor.settings",
				gifFavorites: [
					{
						$type: "social.colibri.beta.embed.defs#gifView",
						id: "https://cdn.test/cat.gif",
						url: "https://cdn.test/cat.gif",
						previewUrl: "https://cdn.test/cat-small.gif",
						width: 320,
						height: 240,
						title: "a cat",
					},
				],
			}),
		);

		const [row] = await database.db.select().from(database.tables.actorSettings);

		expect(row?.gifFavorites).toEqual([
			{
				id: "https://cdn.test/cat.gif",
				url: "https://cdn.test/cat.gif",
				previewUrl: "https://cdn.test/cat-small.gif",
				width: 320,
				height: 240,
				title: "a cat",
			},
		]);
	});

	it("refuses a record written into someone else's personal space", async () => {
		await applyChange(
			deps,
			put(personal, OUTSIDER, "social.colibri.beta.actor.mute", "3lkmute2", {
				$type: "social.colibri.beta.actor.mute",
				subject: MEMBER,
				createdAt: NOW,
			}),
		);

		expect(await database.db.select().from(database.tables.mutes)).toEqual([]);
	});

	it("keeps the newest read cursor per channel across record writes", async () => {
		const write = (cursors: Array<{ channel: string; cursor: string }>) => {
			return applyChange(
				deps,
				put(personal, MEMBER, "social.colibri.beta.channel.read", COMMUNITY, {
					$type: "social.colibri.beta.channel.read",
					community: COMMUNITY,
					cursors,
				}),
			);
		};

		await write([
			{ channel: "3lkchannel1", cursor: "3lkaaaaaaaaa2" },
			{ channel: "3lkchannel2", cursor: "3lkaaaaaaaaa3" },
		]);

		await write([{ channel: "3lkchannel1", cursor: "3lkaaaaaaaaa7" }]);

		await write([
			{ channel: "3lkchannel1", cursor: "3lkaaaaaaaaa4" },
			{ channel: "3lkchannel2", cursor: "3lkaaaaaaaaa1" },
		]);

		const rows = await database.db
			.select({
				channel: database.tables.readCursors.channel,
				cursor: database.tables.readCursors.cursor,
			})
			.from(database.tables.readCursors)
			.where(eq(database.tables.readCursors.did, MEMBER));

		expect(rows.sort((a, b) => a.channel.localeCompare(b.channel))).toEqual([
			{ channel: "3lkchannel1", cursor: "3lkaaaaaaaaa7" },
			{ channel: "3lkchannel2", cursor: "3lkaaaaaaaaa3" },
		]);
	});

	it("drops a community's read cursors when its record is deleted", async () => {
		await applyChange(
			deps,
			put(personal, MEMBER, "social.colibri.beta.channel.read", COMMUNITY, {
				$type: "social.colibri.beta.channel.read",
				community: COMMUNITY,
				cursors: [{ channel: "3lkchannel1", cursor: "3lkaaaaaaaaa2" }],
			}),
		);

		await applyChange(deps, {
			space: personal,
			author: MEMBER,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.channel.read", rkey: COMMUNITY }],
		});

		expect(
			await database.db
				.select()
				.from(database.tables.readCursors)
				.where(eq(database.tables.readCursors.did, MEMBER)),
		).toEqual([]);
	});

	it("keeps cursors apart for two communities whose channels share a key", async () => {
		const otherCommunity = "did:plc:othercommunitysharedskey";

		const write = (community: string, cursor: string) => {
			return applyChange(
				deps,
				put(personal, MEMBER, "social.colibri.beta.channel.read", community, {
					$type: "social.colibri.beta.channel.read",
					community,
					cursors: [{ channel: "3lkchannel1", cursor }],
				}),
			);
		};

		const stored = () => {
			return database.db
				.select({
					community: database.tables.readCursors.community,
					cursor: database.tables.readCursors.cursor,
				})
				.from(database.tables.readCursors)
				.where(eq(database.tables.readCursors.did, MEMBER));
		};

		await write(COMMUNITY, "3lkaaaaaaaaa7");
		await write(otherCommunity, "3lkaaaaaaaaa2");

		expect((await stored()).sort((a, b) => a.community.localeCompare(b.community))).toEqual([
			{ community: COMMUNITY, cursor: "3lkaaaaaaaaa7" },
			{ community: otherCommunity, cursor: "3lkaaaaaaaaa2" },
		]);

		await applyChange(deps, {
			space: personal,
			author: MEMBER,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.channel.read", rkey: otherCommunity }],
		});

		expect(await stored()).toEqual([{ community: COMMUNITY, cursor: "3lkaaaaaaaaa7" }]);
	});
});
