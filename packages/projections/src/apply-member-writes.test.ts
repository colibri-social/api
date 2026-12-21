import { channelSpace, SELF } from "@colibri-social/lexicons";
import { spaceRecordUri } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyChange } from "./apply.js";
import {
	authzChanges,
	COMMUNITY,
	closeProjectionFixture,
	database,
	deps,
	jsonBlob,
	MEMBER,
	NOW,
	OUTSIDER,
	openProjectionFixture,
	PICTURE_CID,
	put,
	SPACES,
	skipped,
	TEXT_CHANNEL,
} from "./apply-test-helpers.js";

beforeEach(openProjectionFixture);
afterEach(closeProjectionFixture);

describe("authority-written collections", () => {
	it("refuses a role written by a member rather than by the community", async () => {
		await applyChange(
			deps,
			put(SPACES.members, MEMBER, "social.colibri.beta.role", "3lkrole1", {
				$type: "social.colibri.beta.role",
				name: "Definitely An Admin",
				permissions: ["community.manage"],
				position: 9999,
			}),
		);

		expect(await database.db.select().from(database.tables.roles)).toEqual([]);
		expect(skipped[0]?.reason).toMatch(/space authority/);
	});

	it("accepts the same role from the community itself", async () => {
		await applyChange(
			deps,
			put(SPACES.members, COMMUNITY, "social.colibri.beta.role", "3lkrole1", {
				$type: "social.colibri.beta.role",
				name: "Moderator",
				permissions: ["member.kick"],
				position: 10,
			}),
		);

		const [row] = await database.db.select().from(database.tables.roles);

		expect(row?.name).toBe("Moderator");
		expect(row?.permissions).toEqual(["member.kick"]);
	});

	it("refuses a member record written by the member it names", async () => {
		await applyChange(
			deps,
			put(SPACES.members, MEMBER, "social.colibri.beta.member", MEMBER, {
				$type: "social.colibri.beta.member",
				subject: MEMBER,
				joinedAt: NOW,
				roles: [],
			}),
		);

		expect(await database.db.select().from(database.tables.members)).toEqual([]);
	});

	it("refuses a channel record written by an outsider", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, OUTSIDER, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "hijacked",
			}),
		);

		expect(await database.db.select().from(database.tables.channels)).toEqual([]);
	});
});

describe("member-written collections", () => {
	it("accepts a message from any member of the channel space", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", "3mry5ybrkzc22", {
				$type: "social.colibri.beta.message",
				text: "hello",
				createdAt: NOW,
			}),
		);

		const [row] = await database.db.select().from(database.tables.messages);

		expect(row?.text).toBe("hello");
		expect(row?.author).toBe(MEMBER);
		expect(row?.community).toBe(COMMUNITY);
	});

	it("stores a message attachment as a json blob the views can read", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", "3mry5ybrowc22", {
				$type: "social.colibri.beta.message",
				text: "with a picture",
				createdAt: NOW,
				attachments: [{ name: "shot.png", blob: jsonBlob(PICTURE_CID) }],
			}),
		);

		expect(skipped).toEqual([]);

		const [row] = await database.db.select().from(database.tables.messages);

		expect(row?.attachments).toEqual([{ name: "shot.png", blob: jsonBlob(PICTURE_CID) }]);
	});

	it("stores a forwarded snapshot whole, blob refs included", async () => {
		const source = {
			space: channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkchannel2"),
			did: OUTSIDER,
			rkey: "3mry5ybrqus22",
			cid: PICTURE_CID,
		};

		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", "3mry5ybrpvk22", {
				$type: "social.colibri.beta.message",
				text: "worth reading",
				createdAt: NOW,
				forward: {
					source,
					createdAt: NOW,
					text: "the original",
					attachments: [{ name: "shot.png", blob: jsonBlob(PICTURE_CID) }],
				},
			}),
		);

		expect(skipped).toEqual([]);

		const [row] = await database.db.select().from(database.tables.messages);

		expect(row?.text).toBe("worth reading");

		expect(row?.forward).toEqual({
			source,
			createdAt: NOW,
			text: "the original",
			attachments: [{ name: "shot.png", blob: jsonBlob(PICTURE_CID) }],
		});
	});

	it("keeps a reply pointing at both the author and the key of its parent", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", "3mry5ybrlyk22", {
				$type: "social.colibri.beta.message",
				text: "replying",
				createdAt: NOW,
				parent: { did: OUTSIDER, rkey: "3mry5ybrkzc22" },
			}),
		);

		const [row] = await database.db.select().from(database.tables.messages);

		expect(row?.parentAuthor).toBe(OUTSIDER);
		expect(row?.parentRkey).toBe("3mry5ybrkzc22");
	});

	it("prefers a reply's parent uri over its record reference", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", "3mry5ybrlyk22", {
				$type: "social.colibri.beta.message",
				text: "replying",
				createdAt: NOW,
				parent: { did: MEMBER, rkey: "3mry5ybrkzc33" },
				parentUri: spaceRecordUri(
					TEXT_CHANNEL,
					OUTSIDER,
					"social.colibri.beta.message",
					"3mry5ybrkzc22",
				),
			}),
		);

		const [row] = await database.db.select().from(database.tables.messages);

		expect(row?.parentAuthor).toBe(OUTSIDER);
		expect(row?.parentRkey).toBe("3mry5ybrkzc22");
	});

	it("falls back to the parent reference when the parent uri points into another space", async () => {
		const elsewhere = channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkchannel2");

		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", "3mry5ybrlyk22", {
				$type: "social.colibri.beta.message",
				text: "replying",
				createdAt: NOW,
				parent: { did: MEMBER, rkey: "3mry5ybrkzc33" },
				parentUri: spaceRecordUri(
					elsewhere,
					OUTSIDER,
					"social.colibri.beta.message",
					"3mry5ybrkzc22",
				),
			}),
		);

		const [row] = await database.db.select().from(database.tables.messages);

		expect(row?.parentAuthor).toBe(MEMBER);
		expect(row?.parentRkey).toBe("3mry5ybrkzc33");
	});

	it("prefers a reaction's uri over its target reference", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.reaction", "3lkreact5", {
				$type: "social.colibri.beta.reaction",
				target: { did: MEMBER, rkey: "3mry5ybrnx333" },
				uri: spaceRecordUri(TEXT_CHANNEL, OUTSIDER, "social.colibri.beta.message", "3mry5ybrnx222"),
				emoji: "👍",
			}),
		);

		const [row] = await database.db.select().from(database.tables.reactions);

		expect(row).toMatchObject({ targetAuthor: OUTSIDER, targetRkey: "3mry5ybrnx222" });
	});

	it("reads a reaction written with a legacy space uri", async () => {
		const legacyUri = spaceRecordUri(
			TEXT_CHANNEL,
			OUTSIDER,
			"social.colibri.beta.message",
			"3mry5ybrnx222",
		).replace(/^at:space\/([^/]+)\//, "at://$1/space/");

		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.reaction", "3lkreact7", {
				$type: "social.colibri.beta.reaction",
				target: { did: MEMBER, rkey: "3mry5ybrnx333" },
				uri: legacyUri,
				emoji: "👍",
			}),
		);

		const [row] = await database.db.select().from(database.tables.reactions);

		expect(row).toMatchObject({ targetAuthor: OUTSIDER, targetRkey: "3mry5ybrnx222" });
	});

	it("falls back to the target reference when the reaction uri names another collection", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.reaction", "3lkreact6", {
				$type: "social.colibri.beta.reaction",
				target: { did: MEMBER, rkey: "3mry5ybrnx333" },
				uri: spaceRecordUri(
					TEXT_CHANNEL,
					OUTSIDER,
					"social.colibri.beta.reaction",
					"3mry5ybrnx222",
				),
				emoji: "👍",
			}),
		);

		const [row] = await database.db.select().from(database.tables.reactions);

		expect(row).toMatchObject({ targetAuthor: MEMBER, targetRkey: "3mry5ybrnx333" });
	});

	it("refuses a message that does not match its lexicon", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", "3mry5ybrmxs22", {
				$type: "social.colibri.beta.message",
				createdAt: NOW,
			}),
		);

		expect(await database.db.select().from(database.tables.messages)).toEqual([]);
		expect(skipped[0]?.reason).toMatch(/text/);
	});

	it("accepts a message written into a voice channel space", async () => {
		const voice = channelSpace(COMMUNITY, "social.colibri.beta.channel.voice", "3lkvoice1");

		await applyChange(
			deps,
			put(voice, MEMBER, "social.colibri.beta.message", "3mry5ybrnx222", {
				$type: "social.colibri.beta.message",
				text: "can you hear me",
				createdAt: NOW,
			}),
		);

		const [row] = await database.db.select().from(database.tables.messages);

		expect(row).toMatchObject({ space: voice, author: MEMBER, text: "can you hear me" });
		expect(skipped).toEqual([]);
	});

	it("accepts a reaction written into a voice channel space", async () => {
		const voice = channelSpace(COMMUNITY, "social.colibri.beta.channel.voice", "3lkvoice1");

		await applyChange(
			deps,
			put(voice, MEMBER, "social.colibri.beta.reaction", "3lkreact4", {
				$type: "social.colibri.beta.reaction",
				target: { did: MEMBER, rkey: "3mry5ybrnx222" },
				emoji: "👍",
			}),
		);

		const [row] = await database.db.select().from(database.tables.reactions);

		expect(row).toMatchObject({
			space: voice,
			author: MEMBER,
			targetRkey: "3mry5ybrnx222",
			emoji: "👍",
		});

		expect(skipped).toEqual([]);
	});

	it("refuses a thread follow written into a voice channel space", async () => {
		const voice = channelSpace(COMMUNITY, "social.colibri.beta.channel.voice", "3lkvoice1");

		await applyChange(
			deps,
			put(voice, MEMBER, "social.colibri.beta.thread.follow", "self", {
				$type: "social.colibri.beta.thread.follow",
				createdAt: NOW,
			}),
		);

		expect(skipped[0]?.reason).toMatch(/not expected/);
	});

	it("removes a message on delete", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", "3mry5ybrkzc22", {
				$type: "social.colibri.beta.message",
				text: "hello",
				createdAt: NOW,
			}),
		);

		await applyChange(deps, {
			space: TEXT_CHANNEL,
			author: MEMBER,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.message", rkey: "3mry5ybrkzc22" }],
		});

		expect(await database.db.select().from(database.tables.messages)).toEqual([]);
	});
});

describe("labels", () => {
	it("records who applied a label so a reader can honour only trusted labelers", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.label", "3lklabel1", {
				$type: "social.colibri.beta.label",
				subject: { did: MEMBER, collection: "social.colibri.beta.message", rkey: "3mry5ybrkzc22" },
				val: "hidden",
				createdAt: NOW,
			}),
		);

		const [row] = await database.db.select().from(database.tables.labels);

		expect(row?.src).toBe(COMMUNITY);
		expect(row?.val).toBe("hidden");
		expect(row?.subjectRkey).toBe("3mry5ybrkzc22");

		expect(authzChanges).toContainEqual({
			community: COMMUNITY,
			collection: "social.colibri.beta.label",
		});
	});

	it("accepts a label from a third-party labeler, leaving trust to the reader", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, OUTSIDER, "social.colibri.beta.label", "3lklabel2", {
				$type: "social.colibri.beta.label",
				subject: { did: MEMBER, collection: "social.colibri.beta.message", rkey: "3mry5ybrkzc22" },
				val: "spoiler",
				createdAt: NOW,
			}),
		);

		const [row] = await database.db.select().from(database.tables.labels);

		expect(row?.src).toBe(OUTSIDER);
	});
});
