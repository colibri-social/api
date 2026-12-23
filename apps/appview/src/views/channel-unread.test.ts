import { COLLECTIONS, channelSpace, LABEL_VALUES, SPACE_TYPES } from "@colibri-social/lexicons";
import { mergeReadCursors } from "@colibri-social/projections";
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
	LABELER,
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

	it("reports a channel read after its newest message key is stored as the cursor", async () => {
		const rkey = nextTid();
		const placement = tidPlus(rkey, 150_000);

		await putMessage(rkey, { placement });

		await database.db.insert(database.tables.notifications).values({
			id: nextTid(),
			recipient: AUTHOR_B,
			kind: "mention",
			community: COMMUNITY,
			space: SPACE,
			author: AUTHOR_A,
			messageAuthor: AUTHOR_A,
			messageRkey: rkey,
			messagePlacement: placement,
			indexedAt: NOW,
		});

		await mergeReadCursors(database, AUTHOR_B, COMMUNITY, [
			{ channel: CHANNEL_SKEY, cursor: rkey },
		]);

		const [status] = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(status).toMatchObject({ hasUnread: false, unreadMentions: 0, cursor: placement });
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

	it("applies each channel's own read cursor across several channels", async () => {
		const readSkey = "3lkchannelread0";
		const quietSkey = "3lkchannelquiet";
		const readSpace = channelSpace(COMMUNITY, SPACE_TYPES.channelText, readSkey);
		const quietSpace = channelSpace(COMMUNITY, SPACE_TYPES.channelText, quietSkey);

		await database.db.insert(database.tables.channels).values([
			{
				space: readSpace,
				community: COMMUNITY,
				spaceType: SPACE_TYPES.channelText,
				skey: readSkey,
				name: "read",
			},
			{
				space: quietSpace,
				community: COMMUNITY,
				spaceType: SPACE_TYPES.channelText,
				skey: quietSkey,
				name: "quiet",
			},
		]);

		const older = nextTid();
		const newer = nextTid();

		await putMessage(older);
		await putMessage(newer, { space: readSpace });

		await database.db.insert(database.tables.notifications).values({
			id: nextTid(),
			recipient: AUTHOR_B,
			kind: "mention",
			community: COMMUNITY,
			space: readSpace,
			author: AUTHOR_A,
			messageAuthor: AUTHOR_A,
			messageRkey: newer,
			indexedAt: NOW,
		});

		await database.db.insert(database.tables.readCursors).values({
			did: AUTHOR_B,
			community: COMMUNITY,
			channel: readSkey,
			cursor: newer,
		});

		const statuses = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });
		const bySpace = new Map(statuses.map((status) => [String(status.channel), status]));

		expect(bySpace.get(SPACE)).toMatchObject({ hasUnread: true, unreadMentions: 0 });
		expect(bySpace.get(readSpace)).toMatchObject({ hasUnread: false, unreadMentions: 0 });
		expect(bySpace.get(quietSpace)).toMatchObject({ hasUnread: false, unreadMentions: 0 });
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

	it("reports every readable channel of a community with more than 50", async () => {
		await database.db.insert(database.tables.channels).values(
			Array.from({ length: 119 }, (_, index) => {
				const skey = `3lkmany${index}`;

				return {
					space: channelSpace(COMMUNITY, SPACE_TYPES.channelText, skey),
					community: COMMUNITY,
					spaceType: SPACE_TYPES.channelText,
					skey,
					name: skey,
				};
			}),
		);

		const all = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY, limit: 50 });
		const acrossSpaces = await views.unreadStatus(AUTHOR_B, { limit: 50 });

		expect(all).toHaveLength(120);
		expect(acrossSpaces).toHaveLength(50);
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

	const putHiddenRun = async (count: number) => {
		const rkeys = Array.from({ length: count }, () => nextTid());

		for (let start = 0; start < rkeys.length; start += 250) {
			const chunk = rkeys.slice(start, start + 250);

			await database.db.insert(database.tables.messages).values(
				chunk.map((rkey) => ({
					space: SPACE,
					author: AUTHOR_A,
					rkey,
					placement: rkey,
					community: COMMUNITY,
					text: "hidden",
					createdAt: NOW,
					fromLegacyRepo: false,
					indexedAt: NOW,
				})),
			);

			await database.db.insert(database.tables.labels).values(
				chunk.map((rkey) => ({
					space: SPACE,
					src: LABELER,
					rkey: nextTid(),
					subjectDid: AUTHOR_A,
					subjectCollection: COLLECTIONS.message,
					subjectRkey: rkey,
					val: LABEL_VALUES.hidden,
					negated: false,
					createdAt: NOW,
				})),
			);
		}
	};

	it.each([1, 4, 5, 6])("finds an unread message after %i hidden ones", async (hidden) => {
		await putHiddenRun(hidden);

		const [before] = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(before).toMatchObject({ hasUnread: false });

		await putMessage(nextTid());

		const [after] = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(after).toMatchObject({ hasUnread: true });
	});

	it("finds an unread message past a run of hidden ones", async () => {
		await putHiddenRun(150);
		await putMessage(nextTid());

		const [status] = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(status).toMatchObject({ hasUnread: true });
	});

	it("stops scanning after 1000 hidden messages", async () => {
		await putHiddenRun(1000);
		await putMessage(nextTid());

		const [status] = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(status).toMatchObject({ hasUnread: false });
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
