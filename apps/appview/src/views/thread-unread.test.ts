import { nextTid } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleListUnreadStatus } from "../routes/channel.js";
import {
	AUTHOR_A,
	AUTHOR_B,
	COMMUNITY,
	closeChannelFixture,
	ctx,
	database,
	NOW,
	openChannelFixture,
	putMessage,
	putThread,
	SECOND_THREAD,
	SECOND_THREAD_SKEY,
	SPACE,
	THREAD,
	THREAD_SKEY,
	views,
} from "./channel-test-helpers.js";
import { unreadThreadStatus } from "./thread-unread.js";

const follow = async (space = THREAD) => {
	await database.db.insert(database.tables.threadFollows).values({
		space,
		did: AUTHOR_B,
		createdAt: NOW,
	});
};

const leave = async () => {
	await database.db.insert(database.tables.leftThreads).values({
		did: AUTHOR_B,
		space: THREAD,
		leftAt: NOW,
	});
};

const ping = async (rkey: string) => {
	await database.db.insert(database.tables.messagePings).values({
		space: THREAD,
		messageAuthor: AUTHOR_A,
		messageRkey: rkey,
		recipient: AUTHOR_B,
		community: COMMUNITY,
		pingedAt: NOW,
	});

	await database.db.insert(database.tables.notifications).values({
		id: nextTid(),
		recipient: AUTHOR_B,
		kind: "mention",
		community: COMMUNITY,
		space: THREAD,
		author: AUTHOR_A,
		messageAuthor: AUTHOR_A,
		messageRkey: rkey,
		indexedAt: NOW,
	});
};

const read = async (cursor: string) => {
	await database.db.insert(database.tables.readCursors).values({
		did: AUTHOR_B,
		community: COMMUNITY,
		channel: THREAD_SKEY,
		cursor,
	});
};

const unread = () => {
	return unreadThreadStatus(ctx, AUTHOR_B, COMMUNITY);
};

beforeEach(async () => {
	await openChannelFixture();

	await database.db.insert(database.tables.members).values({
		community: COMMUNITY,
		did: AUTHOR_B,
		roles: [],
		joinedAt: NOW,
	});
});

afterEach(closeChannelFixture);

describe("unreadThreadStatus", () => {
	it("lists a followed thread with unread messages", async () => {
		const older = nextTid();

		await putThread();
		await follow();
		await putMessage(older, { space: THREAD });
		await read(older);
		await putMessage(nextTid(), { space: THREAD });

		expect(await unread()).toEqual([
			{
				channel: THREAD,
				hasUnread: true,
				unreadMentions: 0,
				cursor: older,
			},
		]);
	});

	it("counts the pings in a thread the viewer never followed", async () => {
		const rkey = nextTid();

		await putThread();
		await putMessage(rkey, { space: THREAD });
		await ping(rkey);

		expect(await unread()).toMatchObject([{ channel: THREAD, hasUnread: true, unreadMentions: 1 }]);
	});

	it("lists a thread started from the viewer's message until they leave it", async () => {
		await putThread({
			anchorSpace: SPACE,
			anchorAuthor: AUTHOR_B,
			anchorRkey: nextTid(),
		});

		await putMessage(nextTid(), { space: THREAD });
		expect(await unread()).toMatchObject([{ channel: THREAD, hasUnread: true }]);

		await leave();
		expect(await unread()).toEqual([]);
	});

	it("leaves out a pinged thread the viewer left", async () => {
		const rkey = nextTid();

		await putThread();
		await putMessage(rkey, { space: THREAD });
		await ping(rkey);
		await leave();

		expect(await unread()).toEqual([]);
	});

	it("leaves out threads the viewer isn't in", async () => {
		await putThread();
		await putMessage(nextTid(), { space: THREAD });

		expect(await unread()).toEqual([]);
	});

	it("leaves out a thread that is read or only has the viewer's own messages", async () => {
		const rkey = nextTid();

		await putThread();
		await follow();
		await putMessage(rkey, { space: THREAD });
		await read(rkey);
		await putMessage(nextTid(), { space: THREAD, author: AUTHOR_B });

		expect(await unread()).toEqual([]);
	});

	it("leaves out closed threads", async () => {
		await putThread({ closedAt: NOW });
		await follow();
		await putMessage(nextTid(), { space: THREAD });

		expect(await unread()).toEqual([]);
	});

	it("leaves out threads the viewer may not read", async () => {
		await putThread({ visibleToMembers: [AUTHOR_A] });
		await follow();
		await putMessage(nextTid(), { space: THREAD });

		expect(await unread()).toEqual([]);
	});

	it("lists the most recently active thread first", async () => {
		await putThread();

		await putThread({
			space: SECOND_THREAD,
			skey: SECOND_THREAD_SKEY,
			lastActivityAt: "2026-08-24T00:00:00.000Z",
		});

		for (const space of [THREAD, SECOND_THREAD]) {
			await follow(space);
			await putMessage(nextTid(), { space });
		}

		expect((await unread()).map((status) => status.channel)).toEqual([SECOND_THREAD, THREAD]);
	});
});

describe("listUnreadStatus", () => {
	beforeEach(async () => {
		await putThread();
		await follow();
		await putMessage(nextTid(), { space: THREAD });
	});

	const listed = async (params: { community?: string }) => {
		const { statuses } = await handleListUnreadStatus(ctx, views, AUTHOR_B, params);

		return statuses.map((status) => status.channel);
	};

	it("adds joined threads after the channels of one community", async () => {
		expect(await listed({ community: COMMUNITY })).toEqual([SPACE, THREAD]);
	});

	it("lists only channels across communities", async () => {
		expect(await listed({})).toEqual([SPACE]);
	});

	it("keeps threads out of the status a cursor update returns", async () => {
		const statuses = await views.unreadStatus(AUTHOR_B, { community: COMMUNITY });

		expect(statuses.map((status) => status.channel)).toEqual([SPACE]);
	});
});
