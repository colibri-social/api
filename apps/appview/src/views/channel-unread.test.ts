import { nextTid, tidPlus } from "@colibri-social/space";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	AUTHOR_A,
	AUTHOR_B,
	CHANNEL_SKEY,
	COMMUNITY,
	closeChannelFixture,
	database,
	NOW,
	openChannelFixture,
	putLabel,
	putMessage,
	putMovedLabel,
	putThread,
	SPACE,
	THREAD,
	views,
} from "./channel-test-helpers.js";

beforeEach(openChannelFixture);
afterEach(closeChannelFixture);

describe("ChannelViews.unreadStatus", () => {
	beforeEach(async () => {
		await database.db.insert(database.tables.members).values({
			community: COMMUNITY,
			did: AUTHOR_B,
			roles: [],
			joinedAt: NOW,
		});
	});

	it("computes hasUnread and unreadMentions relative to the read cursor", async () => {
		const readRkey = nextTid();
		const unreadRkey = nextTid();

		await putMessage(readRkey);
		await putMessage(unreadRkey);

		await database.db.insert(database.tables.notifications).values({
			id: nextTid(),
			recipient: AUTHOR_B,
			kind: "mention",
			community: COMMUNITY,
			space: SPACE,
			author: AUTHOR_A,
			messageAuthor: AUTHOR_A,
			messageRkey: unreadRkey,
			indexedAt: NOW,
		});

		const beforeReading = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(beforeReading).toHaveLength(1);
		expect(beforeReading[0]).toMatchObject({ hasUnread: true, unreadMentions: 1 });

		await database.db.insert(database.tables.readCursors).values({
			did: AUTHOR_B,
			community: COMMUNITY,
			channel: CHANNEL_SKEY,
			cursor: readRkey,
		});

		const afterReadingFirst = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(afterReadingFirst[0]).toMatchObject({ hasUnread: true, unreadMentions: 1 });

		await database.db
			.update(database.tables.readCursors)
			.set({ cursor: unreadRkey })
			.where(
				and(
					eq(database.tables.readCursors.did, AUTHOR_B),
					eq(database.tables.readCursors.channel, CHANNEL_SKEY),
				),
			);

		const afterReadingAll = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(afterReadingAll[0]).toMatchObject({ hasUnread: false, unreadMentions: 0 });
	});

	it("ignores a cursor another community holds for a channel with the same key", async () => {
		const rkey = nextTid();

		await putMessage(rkey);

		await database.db.insert(database.tables.readCursors).values({
			did: AUTHOR_B,
			community: "did:plc:othercommunitysharedskey",
			channel: CHANNEL_SKEY,
			cursor: rkey,
		});

		const [status] = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(status).toMatchObject({ hasUnread: true });
		expect(status?.cursor).toBeUndefined();
	});

	it("counts replies as pings and leaves plain message notifications out", async () => {
		const notify = async (kind: "mention" | "reply" | "message") => {
			const rkey = nextTid();

			await putMessage(rkey);

			await database.db.insert(database.tables.notifications).values({
				id: nextTid(),
				recipient: AUTHOR_B,
				kind,
				community: COMMUNITY,
				space: SPACE,
				author: AUTHOR_A,
				messageAuthor: AUTHOR_A,
				messageRkey: rkey,
				indexedAt: NOW,
			});
		};

		await notify("mention");
		await notify("reply");
		await notify("message");

		const status = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(status[0]).toMatchObject({ hasUnread: true, unreadMentions: 2 });
	});

	it("does not count the caller's own message as unread", async () => {
		await putMessage(nextTid(), { author: AUTHOR_B });

		const own = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(own).toHaveLength(1);
		expect(own[0]).toMatchObject({ hasUnread: false, unreadMentions: 0 });

		await putMessage(nextTid());

		const fromSomeoneElse = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(fromSomeoneElse[0]).toMatchObject({ hasUnread: true });
	});

	it("does not count a hidden message as unread, nor its mention", async () => {
		const rkey = nextTid();

		await putMessage(rkey);

		await database.db.insert(database.tables.notifications).values({
			id: nextTid(),
			recipient: AUTHOR_B,
			kind: "mention",
			community: COMMUNITY,
			space: SPACE,
			author: AUTHOR_A,
			messageAuthor: AUTHOR_A,
			messageRkey: rkey,
			indexedAt: NOW,
		});

		const before = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(before[0]).toMatchObject({ hasUnread: true, unreadMentions: 1 });

		await putLabel(rkey, "hidden");

		const after = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(after[0]).toMatchObject({ hasUnread: false, unreadMentions: 0 });
	});

	it("does not count a mention whose message was deleted", async () => {
		const kept = nextTid();

		await putMessage(kept);

		for (const rkey of [kept, nextTid()]) {
			await database.db.insert(database.tables.notifications).values({
				id: nextTid(),
				recipient: AUTHOR_B,
				kind: "reply",
				community: COMMUNITY,
				space: SPACE,
				author: AUTHOR_A,
				messageAuthor: AUTHOR_A,
				messageRkey: rkey,
				indexedAt: NOW,
			});
		}

		const status = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(status[0]).toMatchObject({ unreadMentions: 1 });
	});

	it("counts a message whose key is below the cursor but whose placement is above it", async () => {
		const read = nextTid();
		const late = nextTid();
		const skewed = tidPlus(read, -1);

		await putMessage(read);
		await putMessage(skewed, { placement: late });

		await database.db.insert(database.tables.readCursors).values({
			did: AUTHOR_B,
			community: COMMUNITY,
			channel: CHANNEL_SKEY,
			cursor: read,
		});

		await database.db.insert(database.tables.notifications).values({
			id: nextTid(),
			recipient: AUTHOR_B,
			kind: "mention",
			community: COMMUNITY,
			space: SPACE,
			author: AUTHOR_A,
			messageAuthor: AUTHOR_A,
			messageRkey: skewed,
			messagePlacement: late,
			indexedAt: NOW,
		});

		const status = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(status[0]).toMatchObject({ hasUnread: true, unreadMentions: 1 });
	});

	it("counts a message moved in after the read cursor", async () => {
		const original = nextTid();

		await putThread();
		await putMessage(original, { space: THREAD });

		const read = nextTid();

		await database.db.insert(database.tables.readCursors).values({
			did: AUTHOR_B,
			community: COMMUNITY,
			channel: CHANNEL_SKEY,
			cursor: read,
		});

		const before = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(before[0]).toMatchObject({ hasUnread: false });

		await putMovedLabel(original, SPACE, nextTid(), { space: THREAD });

		const after = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(after[0]).toMatchObject({ hasUnread: true });
	});
});
