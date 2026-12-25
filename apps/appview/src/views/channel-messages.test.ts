import { nextTid } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ATTACHMENT_CID,
	AUTHOR_A,
	AUTHOR_B,
	asDeletedView,
	asMessageView,
	COMMUNITY,
	closeChannelFixture,
	database,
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

describe("ChannelViews.messages", () => {
	it("pages newest first by default, honours the cursor, and reverses to oldest first", async () => {
		const rkeys = [nextTid(), nextTid(), nextTid()];

		for (const rkey of rkeys) await putMessage(rkey);

		const firstPage = await views.messages(SPACE, null, { limit: 2 });

		expect(firstPage.messages.map((message) => message.rkey)).toEqual([rkeys[2], rkeys[1]]);
		expect(firstPage.cursor).toBe(rkeys[1]);

		const secondPage = await views.messages(SPACE, null, {
			limit: 2,
			cursor: firstPage.cursor,
		});

		expect(secondPage.messages.map((message) => message.rkey)).toEqual([rkeys[0]]);
		expect(secondPage.cursor).toBeUndefined();

		const reversed = await views.messages(SPACE, null, { limit: 10, reverse: true });

		expect(reversed.messages.map((message) => message.rkey)).toEqual(rkeys);
	});

	it("keeps returning a cursor until every page is read, in both directions", async () => {
		const rkeys = [nextTid(), nextTid(), nextTid(), nextTid(), nextTid()];

		for (const rkey of rkeys) await putMessage(rkey);

		const pageAll = async (reverse: boolean) => {
			const pages: string[][] = [];
			let cursor: string | undefined;

			do {
				const page = await views.messages(SPACE, null, { limit: 2, cursor, reverse });

				pages.push(page.messages.map((message) => message.rkey));
				cursor = page.cursor;
			} while (cursor && pages.length < 10);

			return pages;
		};

		expect(await pageAll(false)).toEqual([[rkeys[4], rkeys[3]], [rkeys[2], rkeys[1]], [rkeys[0]]]);
		expect(await pageAll(true)).toEqual([[rkeys[0], rkeys[1]], [rkeys[2], rkeys[3]], [rkeys[4]]]);

		const forward = await views.messages(SPACE, null, {
			limit: 2,
			cursor: rkeys[0],
			reverse: true,
		});

		expect(forward.messages.map((message) => message.rkey)).toEqual([rkeys[1], rkeys[2]]);
		expect(forward.cursor).toBe(rkeys[2]);
	});

	it("shows a bridged message's remote author in place of the community", async () => {
		const rkey = nextTid();

		await putMessage(rkey, {
			author: COMMUNITY,
			bridged: {
				registration: "3lkbridgeaaaa",
				platform: "chat",
				remoteId: "alice-1",
				name: "Alice Elsewhere",
				avatar: { $type: "blob", ref: { $link: ATTACHMENT_CID }, mimeType: "image/png", size: 1 },
			},
		});

		const [message] = (await views.messages(SPACE, null, { limit: 10 })).messages;

		expect(message?.author).toMatchObject({
			did: COMMUNITY,
			displayName: "Alice Elsewhere",
			isBot: false,
			bridge: { registration: "3lkbridgeaaaa", platform: "chat", remoteId: "alice-1" },
		});

		const avatar = new URL(message?.author.avatar ?? "");

		expect(avatar.searchParams.get("did")).toBe(COMMUNITY);
		expect(avatar.searchParams.get("cid")).toBe(ATTACHMENT_CID);
		expect(avatar.searchParams.get("space")).toBe(SPACE);
	});

	it("ignores bridged attribution on a message the community did not write", async () => {
		const rkey = nextTid();

		await putMessage(rkey, {
			bridged: {
				registration: "3lkbridgeaaaa",
				platform: "chat",
				remoteId: "mallory",
				name: "Not Really",
			},
		});

		const [message] = (await views.messages(SPACE, null, { limit: 10 })).messages;

		expect(message?.author.did).toBe(AUTHOR_A);
		expect(message?.author.displayName).not.toBe("Not Really");
		expect(message?.author.bridge).toBeUndefined();
	});

	it("resolves a reply's parent without recursing into the grandparent", async () => {
		const grandparentRkey = nextTid();
		const parentRkey = nextTid();
		const childRkey = nextTid();

		await putMessage(grandparentRkey, { text: "grandparent" });

		await putMessage(parentRkey, {
			text: "parent",
			parentAuthor: AUTHOR_A,
			parentRkey: grandparentRkey,
		});

		await putMessage(childRkey, {
			text: "child",
			parentAuthor: AUTHOR_A,
			parentRkey: parentRkey,
		});

		const page = await views.messages(SPACE, null, { limit: 10 });
		const child = page.messages.find((message) => message.rkey === childRkey);
		const parent = asMessageView(child?.parent);

		expect(parent?.rkey).toBe(parentRkey);
		expect(parent?.parent).toBeUndefined();
	});

	it("stands a withheld parent in as a deleted message", async () => {
		const parentRkey = nextTid();
		const childRkey = nextTid();

		await putMessage(parentRkey, { text: "hidden parent" });
		await putMessage(childRkey, { text: "reply", parentAuthor: AUTHOR_A, parentRkey });
		await putLabel(parentRkey, "hidden");

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 10 });

		expect(page.messages.map((message) => message.rkey)).toEqual([childRkey]);

		const child = page.messages[0];

		expect(asMessageView(child?.parent)).toBeUndefined();
		expect(asDeletedView(child?.parent)).toMatchObject({ rkey: parentRkey, channel: SPACE });
	});

	it("stands a parent that no longer exists in as a deleted message", async () => {
		const childRkey = nextTid();

		await putMessage(childRkey, {
			text: "orphan",
			parentAuthor: AUTHOR_A,
			parentRkey: nextTid(),
		});

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 10 });

		expect(asDeletedView(page.messages[0]?.parent)).toBeDefined();
	});

	it("shows a moderator the real parent where others see a stand-in", async () => {
		const parentRkey = nextTid();
		const childRkey = nextTid();

		await putMessage(parentRkey, { text: "hidden parent" });
		await putMessage(childRkey, { text: "reply", parentAuthor: AUTHOR_A, parentRkey });
		await putLabel(parentRkey, "hidden");

		const page = await views.messages(SPACE, AUTHOR_A, { limit: 10 });
		const child = page.messages.find((message) => message.rkey === childRkey);

		expect(asMessageView(child?.parent)).toMatchObject({ text: "hidden parent" });
	});

	it("marks messages from a migrated legacy repo", async () => {
		const rkey = nextTid();

		await putMessage(rkey, { fromLegacyRepo: true });

		const page = await views.messages(SPACE, null, { limit: 10 });

		expect(page.messages[0]?.legacy).toBe(true);
	});

	it("drops custom emoji the community's policy disallows and keeps the text", async () => {
		const own = `at://${COMMUNITY}/blue.moji.collection.item/shipit`;
		const foreign = "at://did:plc:otherspaceotherspaceother/blue.moji.collection.item/owl";

		const emoji = (byteStart: number, uri: string) => {
			return {
				index: { byteStart, byteEnd: byteStart + 4 },
				features: [{ $type: "social.colibri.beta.richtext.facet#customEmoji", uri }],
			};
		};

		const rkey = nextTid();

		await putMessage(rkey, { text: "🚀 🦉", facets: [emoji(0, own), emoji(5, foreign)] });

		const uris = async () => {
			const page = await views.messages(SPACE, null, { limit: 10 });
			const message = page.messages[0];

			expect(message?.text).toBe("🚀 🦉");

			return (message?.facets ?? []).map(
				(facet) => (facet.features[0] as { uri?: string } | undefined)?.uri,
			);
		};

		expect(await uris()).toEqual([own, foreign]);

		const setPolicy = (customEmoji: string) => {
			return database.db
				.update(database.tables.communities)
				.set({ customEmoji })
				.where(eq(database.tables.communities.did, COMMUNITY));
		};

		await setPolicy("local");
		expect(await uris()).toEqual([own]);

		await setPolicy("none");
		expect(await uris()).toEqual([]);
	});
});

describe("ChannelViews.messages page keys", () => {
	it("reports each page's message keys before hydrating it", async () => {
		const rkeys = [nextTid(), nextTid(), nextTid(), nextTid()];

		for (const rkey of rkeys) await putMessage(rkey);

		const pages: string[][] = [];

		await views.messages(
			SPACE,
			null,
			{ limit: 2 },
			{ onPage: (keys) => void pages.push(keys.map((key) => key.rkey)) },
		);

		await views.messages(
			SPACE,
			null,
			{ limit: 4, around: rkeys[1] },
			{ onPage: (keys) => void pages.push(keys.map((key) => key.rkey)) },
		);

		expect(pages[0]).toEqual([rkeys[3], rkeys[2]]);
		expect(pages.slice(1).flat().sort()).toEqual([rkeys[0], rkeys[1], rkeys[2], rkeys[3]].sort());
	});

	it("reports a moved message with the space it was written in", async () => {
		const rkey = nextTid();
		const keys: { space: string; rkey: string }[] = [];

		await putMessage(rkey);
		await putThread();
		await putMovedLabel(rkey, THREAD, nextTid());

		await views.messages(
			THREAD,
			null,
			{ limit: 10 },
			{ onPage: (page) => void keys.push(...page) },
		);

		expect(keys).toEqual([{ space: SPACE, author: AUTHOR_A, rkey }]);
	});
});

describe("ChannelViews.messages around a message", () => {
	const seed = async (count: number) => {
		const rkeys = Array.from({ length: count }, () => nextTid());

		for (const rkey of rkeys) await putMessage(rkey);

		return rkeys;
	};

	it("centres the page on the message, newest first, with a cursor each way", async () => {
		const rkeys = await seed(7);

		const page = await views.messages(SPACE, null, { limit: 4, around: rkeys[3] });

		expect(page.messages.map((message) => message.rkey)).toEqual([
			rkeys[5],
			rkeys[4],
			rkeys[3],
			rkeys[2],
		]);

		expect(page.cursor).toBe(rkeys[2]);
		expect(page.forwardCursor).toBe(rkeys[5]);

		const older = await views.messages(SPACE, null, { limit: 10, cursor: page.cursor });

		expect(older.messages.map((message) => message.rkey)).toEqual([rkeys[1], rkeys[0]]);

		const newer = await views.messages(SPACE, null, {
			limit: 10,
			cursor: page.forwardCursor,
			reverse: true,
		});

		expect(newer.messages.map((message) => message.rkey)).toEqual([rkeys[6]]);
	});

	it("omits both cursors when the page reaches each end", async () => {
		const rkeys = await seed(3);

		const page = await views.messages(SPACE, null, { limit: 10, around: rkeys[1] });

		expect(page.messages.map((message) => message.rkey)).toEqual([rkeys[2], rkeys[1], rkeys[0]]);
		expect(page.cursor).toBeUndefined();
		expect(page.forwardCursor).toBeUndefined();
	});

	it("ignores cursor and reverse when around is set", async () => {
		const rkeys = await seed(3);

		const page = await views.messages(SPACE, null, {
			limit: 2,
			around: rkeys[1],
			cursor: rkeys[0],
			reverse: true,
		});

		expect(page.messages.map((message) => message.rkey)).toEqual([rkeys[2], rkeys[1]]);
	});

	it("returns only the message at a limit of one, and still points at newer messages", async () => {
		const rkeys = await seed(3);

		const page = await views.messages(SPACE, null, { limit: 1, around: rkeys[1] });

		expect(page.messages.map((message) => message.rkey)).toEqual([rkeys[1]]);
		expect(page.cursor).toBe(rkeys[1]);
		expect(page.forwardCursor).toBe(rkeys[1]);
	});

	it("leaves out a withheld message at the centre", async () => {
		const rkeys = await seed(3);

		await putLabel(rkeys[1] as string, "hidden");

		const page = await views.messages(SPACE, null, { limit: 4, around: rkeys[1] });

		expect(page.messages.map((message) => message.rkey)).toEqual([rkeys[2], rkeys[0]]);
	});
});
