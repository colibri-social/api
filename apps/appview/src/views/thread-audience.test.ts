import { type ActorAuthz, BASELINE_PERMISSIONS } from "@colibri-social/community";
import { COLLECTIONS, LABEL_VALUES } from "@colibri-social/lexicons";
import { nextTid } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ThreadRow } from "./thread.js";
import { ThreadAudience } from "./thread-audience.js";
import {
	AUTHOR,
	actors,
	authz,
	COMMUNITY,
	channels,
	closeThreadFixture,
	ctx,
	database,
	NOW,
	openThreadFixture,
	putThread,
	SPACE,
	THREAD,
	THREAD_SKEY,
	threads,
} from "./thread-test-helpers.js";

const viewer = (letter: string): string => {
	return `did:plc:7fkdlwjqmzcuvvpjbztk${letter.repeat(4)}`;
};

const NEW_HERE = viewer("b");
const CAUGHT_UP = viewer("c");
const MUTED = viewer("d");
const FOLLOWING = viewer("e");
const PINGED = viewer("f");
const LEFT = viewer("g");
const BEHIND = viewer("h");
const MODERATOR = viewer("i");

const AVATAR = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";

const VIEWERS = [AUTHOR, NEW_HERE, CAUGHT_UP, MUTED, FOLLOWING, PINGED, LEFT, BEHIND, MODERATOR];

const post = async (
	author: string,
	space = THREAD,
	values: Partial<typeof database.tables.messages.$inferInsert> = {},
): Promise<string> => {
	const rkey = nextTid();

	await database.db.insert(database.tables.messages).values({
		space,
		author,
		rkey,
		placement: rkey,
		community: COMMUNITY,
		text: `said by ${author}`,
		createdAt: NOW,
		indexedAt: NOW,
		...values,
	});

	return rkey;
};

const label = (space: string, subjectDid: string, subjectRkey: string, val: string) => {
	return database.db.insert(database.tables.labels).values({
		space,
		src: COMMUNITY,
		rkey: nextTid(),
		subjectDid,
		subjectCollection: COLLECTIONS.message,
		subjectRkey,
		val,
		negated: false,
		createdAt: NOW,
		...(val === LABEL_VALUES.moved ? { destination: THREAD, batch: nextTid() } : {}),
	});
};

const ping = async (recipient: string, rkey: string): Promise<void> => {
	const { messagePings, notifications } = database.tables;

	await database.db.insert(messagePings).values({
		space: THREAD,
		messageAuthor: AUTHOR,
		messageRkey: rkey,
		recipient,
		community: COMMUNITY,
		pingedAt: NOW,
	});

	await database.db.insert(notifications).values({
		recipient,
		id: nextTid(),
		kind: "mention",
		community: COMMUNITY,
		space: THREAD,
		author: AUTHOR,
		messageAuthor: AUTHOR,
		messageRkey: rkey,
		messagePlacement: rkey,
		indexedAt: NOW,
	});
};

const authzOf = (did: string): ActorAuthz => {
	if (did === MODERATOR) return { ...authz(), actor: did };

	return {
		community: COMMUNITY,
		actor: did,
		member: { did, roles: [], joinedAt: NOW, nickname: null },
		isOwner: false,
		isBanned: false,
		roles: [],
		baseline: BASELINE_PERMISSIONS,
	};
};

const hideModerated = (did: string) => {
	return database.db.insert(database.tables.spaceModerations).values({
		did,
		community: COMMUNITY,
		hideModeratedMessages: true,
	});
};

const viewsOneByOne = (row: ThreadRow) => {
	return Promise.all(VIEWERS.map((did) => threads.view(row, authzOf(did), did)));
};

const viewsTogether = (row: ThreadRow) => {
	const audience = new ThreadAudience(ctx, channels, actors, row);

	return Promise.all(VIEWERS.map((did) => threads.view(row, authzOf(did), did, { audience })));
};

const threadRow = async (): Promise<ThreadRow> => {
	const row = await threads.row(THREAD);

	if (!row) throw new Error("the thread is missing");

	return row;
};

beforeEach(async () => {
	await openThreadFixture();
	await putThread();

	const { leftThreads, mutes, readCursors, threadFollows } = database.tables;
	const first = await post(AUTHOR);
	const second = await post(NEW_HERE);
	const cursor = { community: COMMUNITY, channel: THREAD_SKEY, updatedAt: NOW };

	await ping(PINGED, first);
	await ping(LEFT, first);

	await database.db.insert(readCursors).values([
		{ ...cursor, did: CAUGHT_UP, cursor: second },
		{ ...cursor, did: BEHIND, cursor: first },
	]);

	await database.db
		.insert(mutes)
		.values({ did: MUTED, rkey: nextTid(), subject: THREAD, createdAt: NOW });

	await database.db.insert(threadFollows).values({ space: THREAD, did: FOLLOWING, createdAt: NOW });

	await database.db.insert(leftThreads).values({ did: LEFT, space: THREAD, leftAt: NOW });
});

afterEach(closeThreadFixture);

describe("ThreadAudience", () => {
	it("gives each viewer the view they get alone", async () => {
		const row = await threadRow();
		const together = await viewsTogether(row);
		const unread = together.map((view) => view?.viewer?.hasUnread);

		expect(together).toEqual(await viewsOneByOne(row));
		expect(unread).toEqual([true, true, false, true, true, true, true, true, true]);

		expect(together.map((view) => view?.viewer?.unreadMentions)).toEqual([
			0, 0, 0, 0, 0, 1, 1, 0, 0,
		]);

		expect(together.map((view) => view?.viewer?.following)).toEqual(
			VIEWERS.map((did) => did === FOLLOWING || did === PINGED),
		);
	});

	it("leaves out a hidden message", async () => {
		const hidden = await post(NEW_HERE);

		await label(THREAD, NEW_HERE, hidden, LABEL_VALUES.hidden);

		const row = await threadRow();

		expect(await viewsTogether(row)).toEqual(await viewsOneByOne(row));
	});

	it("counts a message that was moved into the thread", async () => {
		const moved = await post(CAUGHT_UP, SPACE);

		await label(SPACE, CAUGHT_UP, moved, LABEL_VALUES.moved);

		const row = await threadRow();
		const together = await viewsTogether(row);

		expect(together).toEqual(await viewsOneByOne(row));
		expect(together[2]?.viewer?.following).toBe(true);
	});

	it("shows a hidden message to its author and to moderators", async () => {
		const hidden = await post(CAUGHT_UP);

		await label(THREAD, CAUGHT_UP, hidden, LABEL_VALUES.hidden);

		const together = await viewsTogether(await threadRow());

		const seeing = VIEWERS.filter((_, index) => {
			return together[index]?.lastMessage?.rkey === hidden;
		});

		expect(together).toEqual(await viewsOneByOne(await threadRow()));
		expect(seeing).toEqual([CAUGHT_UP, MODERATOR]);
	});

	it("keeps moderators with opposite settings apart, whoever comes first", async () => {
		const shown = await post(NEW_HERE);
		const hidden = await post(CAUGHT_UP);
		const other = viewer("j");

		await label(THREAD, CAUGHT_UP, hidden, LABEL_VALUES.hidden);
		await hideModerated(other);

		const row = await threadRow();

		const previewsFor = async (dids: string[]) => {
			const audience = new ThreadAudience(ctx, channels, actors, row);
			const rkeys: Record<string, string | undefined> = {};

			for (const did of dids) {
				const moderator = { ...authz(), actor: did };
				const view = await threads.view(row, moderator, did, { audience });

				rkeys[did] = view?.lastMessage?.rkey;
			}

			return rkeys;
		};

		const expected = { [MODERATOR]: hidden, [other]: shown };

		expect(await previewsFor([MODERATOR, other])).toEqual(expected);
		expect(await previewsFor([other, MODERATOR])).toEqual(expected);
	});

	it("shows a moderator who hides hidden messages their own one", async () => {
		const hidden = await post(MODERATOR);

		await label(THREAD, MODERATOR, hidden, LABEL_VALUES.hidden);
		await hideModerated(MODERATOR);

		const together = await viewsTogether(await threadRow());

		expect(together).toEqual(await viewsOneByOne(await threadRow()));
		expect(together[VIEWERS.indexOf(MODERATOR)]?.lastMessage?.rkey).toBe(hidden);
	});

	it("looks past more hidden messages than it reads at first", async () => {
		for (let index = 0; index < 8; index += 1) {
			await label(THREAD, MUTED, await post(MUTED), LABEL_VALUES.hidden);
		}

		const row = await threadRow();

		expect(await viewsTogether(row)).toEqual(await viewsOneByOne(row));
	});

	it("finds the newest message by someone else behind many of the viewer's own", async () => {
		for (let index = 0; index < 8; index += 1) await post(BEHIND);

		const row = await threadRow();
		const together = await viewsTogether(row);

		expect(together).toEqual(await viewsOneByOne(row));
		expect(together[VIEWERS.indexOf(BEHIND)]?.viewer?.hasUnread).toBe(true);
	});

	it("leaves out a mention in a hidden or deleted message", async () => {
		const hidden = await post(AUTHOR);

		await ping(PINGED, hidden);
		await ping(PINGED, nextTid());
		await label(THREAD, AUTHOR, hidden, LABEL_VALUES.hidden);

		const row = await threadRow();
		const together = await viewsTogether(row);

		expect(together).toEqual(await viewsOneByOne(row));
		expect(together[VIEWERS.indexOf(PINGED)]?.viewer?.unreadMentions).toBe(1);
	});

	it("signs the avatar of a bridged author for each viewer", async () => {
		await post(COMMUNITY, THREAD, {
			bridged: {
				registration: "3lkbridgeaaaa",
				platform: "chat",
				remoteId: "alice-1",
				name: "Alice Elsewhere",
				avatar: { $type: "blob", ref: { $link: AVATAR }, mimeType: "image/png", size: 1 },
			},
		} as never);

		const together = await viewsTogether(await threadRow());

		const signedFor = together.map((view) => {
			const avatar = view?.lastMessage?.authorProfile?.avatar;

			return avatar ? new URL(avatar).searchParams.get("viewer") : null;
		});

		expect(signedFor).toEqual(VIEWERS);
	});

	it("gives an empty thread no last message and nothing unread", async () => {
		await database.db.delete(database.tables.messages);

		const row = await threadRow();

		expect(await viewsTogether(row)).toEqual(await viewsOneByOne(row));
	});
});
