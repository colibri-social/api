import { COLLECTIONS } from "@colibri-social/lexicons";
import { nextTid } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	AUTHOR_A,
	AUTHOR_B,
	COMMUNITY,
	closeChannelFixture,
	database,
	LABELER,
	NOW,
	OTHER_LABELER,
	openChannelFixture,
	putLabel,
	putMessage,
	SPACE,
	views,
} from "./channel-test-helpers.js";

beforeEach(openChannelFixture);
afterEach(closeChannelFixture);

describe("ChannelViews.messages labels", () => {
	it("only surfaces labels from labelers the community names, and drops negated ones", async () => {
		const rkey = nextTid();

		await putMessage(rkey);

		await database.db.insert(database.tables.labels).values([
			{
				space: SPACE,
				src: LABELER,
				rkey: nextTid(),
				subjectDid: AUTHOR_A,
				subjectCollection: COLLECTIONS.message,
				subjectRkey: rkey,
				val: "spoiler",
				negated: false,
				createdAt: "2026-01-01T00:00:00.000Z",
			},
			{
				space: SPACE,
				src: LABELER,
				rkey: nextTid(),
				subjectDid: AUTHOR_A,
				subjectCollection: COLLECTIONS.message,
				subjectRkey: rkey,
				val: "hidden",
				negated: false,
				createdAt: "2026-01-01T00:00:00.000Z",
			},
			{
				space: SPACE,
				src: LABELER,
				rkey: nextTid(),
				subjectDid: AUTHOR_A,
				subjectCollection: COLLECTIONS.message,
				subjectRkey: rkey,
				val: "hidden",
				negated: true,
				createdAt: "2026-01-02T00:00:00.000Z",
			},
			{
				space: SPACE,
				src: OTHER_LABELER,
				rkey: nextTid(),
				subjectDid: AUTHOR_A,
				subjectCollection: COLLECTIONS.message,
				subjectRkey: rkey,
				val: "spoiler",
				negated: false,
				createdAt: "2026-01-01T00:00:00.000Z",
			},
		]);

		const page = await views.messages(SPACE, null, { limit: 10 });
		const labels = page.messages[0]?.labels ?? [];

		expect(labels).toHaveLength(1);
		expect(labels[0]).toMatchObject({ src: LABELER, val: "spoiler" });
	});

	it("resolves a label against its record key, not its author-supplied timestamp", async () => {
		const rkey = nextTid();

		await putMessage(rkey);

		const applied = nextTid();
		const retracted = nextTid();
		const sameInstant = "2026-01-01T00:00:00.000Z";

		const label = (labelRkey: string, negated: boolean) => {
			return {
				space: SPACE,
				src: LABELER,
				rkey: labelRkey,
				subjectDid: AUTHOR_A,
				subjectCollection: COLLECTIONS.message,
				subjectRkey: rkey,
				val: "hidden",
				negated,
				createdAt: sameInstant,
			};
		};

		await database.db
			.insert(database.tables.labels)
			.values([label(retracted, true), label(applied, false)]);

		const page = await views.messages(SPACE, null, { limit: 10 });

		expect(page.messages[0]?.labels).toEqual([]);
	});

	it("withholds a message an honoured labeler hid", async () => {
		const visible = nextTid();
		const withheld = nextTid();

		await putMessage(visible, { text: "fine" });
		await putMessage(withheld, { text: "spam" });
		await putLabel(withheld, "hidden");

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 10 });

		expect(page.messages.map((message) => message.rkey)).toEqual([visible]);
	});

	it("keeps a message whose author has a hidden label on another message", async () => {
		const older = nextTid();
		const shown = nextTid();
		const other = nextTid();

		await putMessage(older);
		await putMessage(shown);
		await putMessage(other, { author: AUTHOR_B });
		await putLabel(older, "hidden");
		await putLabel(shown, "hidden", { subjectDid: AUTHOR_B });

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 2 });

		expect(page.messages.map((message) => message.rkey)).toEqual([other, shown]);
		expect(page.messages.every((message) => message.labels.length === 0)).toBe(true);
	});

	it("applies labels and reactions to both halves of a page around a message", async () => {
		const older = nextTid();
		const hidden = nextTid();
		const anchor = nextTid();
		const newer = nextTid();

		for (const rkey of [older, hidden, anchor, newer]) await putMessage(rkey);

		await putLabel(hidden, "hidden");

		await database.db.insert(database.tables.reactions).values([
			{
				space: SPACE,
				author: AUTHOR_B,
				rkey: nextTid(),
				targetAuthor: AUTHOR_A,
				targetRkey: older,
				emoji: "thumbsup",
			},
			{
				space: SPACE,
				author: AUTHOR_B,
				rkey: nextTid(),
				targetAuthor: AUTHOR_A,
				targetRkey: newer,
				emoji: "tada",
			},
		]);

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 6, around: anchor });
		const byRkey = new Map(page.messages.map((message) => [message.rkey, message]));

		expect([...byRkey.keys()]).toEqual([newer, anchor, older]);
		expect(byRkey.get(older)?.reactions.map((reaction) => reaction.emoji)).toEqual(["thumbsup"]);
		expect(byRkey.get(newer)?.reactions.map((reaction) => reaction.emoji)).toEqual(["tada"]);
		expect(byRkey.get(anchor)?.reactions).toEqual([]);
	});

	it("ignores a hidden label from a labeler the community does not name", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putLabel(rkey, "hidden", { src: OTHER_LABELER });

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 10 });

		expect(page.messages.map((message) => message.rkey)).toEqual([rkey]);
	});

	it("serves a hidden message back once the label is retracted", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putLabel(rkey, "hidden");

		expect((await views.messages(SPACE, AUTHOR_B, { limit: 10 })).messages).toEqual([]);

		await putLabel(rkey, "hidden", { negated: true });

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 10 });

		expect(page.messages.map((message) => message.rkey)).toEqual([rkey]);
	});

	it("still shows a hidden message to its own author, with the label attached", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putLabel(rkey, "hidden", { negated: false });

		const page = await views.messages(SPACE, AUTHOR_A, { limit: 10 });

		expect(page.messages.map((message) => message.rkey)).toEqual([rkey]);

		expect(page.messages[0]?.labels).toEqual([
			expect.objectContaining({ src: LABELER, val: "hidden" }),
		]);
	});

	it("still shows a hidden message to a moderator holding label.apply", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putLabel(rkey, "hidden");

		await database.db.insert(database.tables.roles).values({
			community: COMMUNITY,
			rkey: "3lkmoderator00",
			name: "Moderator",
			position: 1,
			permissions: ["label.apply"],
			channelOverrides: [],
			protected: false,
		});

		await database.db.insert(database.tables.members).values({
			community: COMMUNITY,
			did: AUTHOR_B,
			roles: ["3lkmoderator00"],
			joinedAt: NOW,
		});

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 10 });

		expect(page.messages.map((message) => message.rkey)).toEqual([rkey]);
	});

	it("keeps spoiler labels on the messages it does serve", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putLabel(rkey, "spoiler");

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 10 });

		expect(page.messages[0]?.labels).toEqual([
			expect.objectContaining({ src: LABELER, val: "spoiler" }),
		]);
	});
});
