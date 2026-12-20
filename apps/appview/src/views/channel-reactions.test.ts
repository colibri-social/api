import { nextTid } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	AUTHOR_A,
	AUTHOR_B,
	COMMUNITY,
	closeChannelFixture,
	database,
	openChannelFixture,
	putMessage,
	SPACE,
	views,
} from "./channel-test-helpers.js";

beforeEach(openChannelFixture);
afterEach(closeChannelFixture);

describe("ChannelViews.messages reactions", () => {
	it("aggregates reactions by emoji and flags whether the viewer reacted", async () => {
		const rkey = nextTid();

		await putMessage(rkey);

		await database.db.insert(database.tables.reactions).values([
			{
				space: SPACE,
				author: AUTHOR_A,
				rkey: nextTid(),
				targetAuthor: AUTHOR_A,
				targetRkey: rkey,
				emoji: "thumbsup",
			},
			{
				space: SPACE,
				author: AUTHOR_B,
				rkey: nextTid(),
				targetAuthor: AUTHOR_A,
				targetRkey: rkey,
				emoji: "thumbsup",
			},
			{
				space: SPACE,
				author: AUTHOR_B,
				rkey: nextTid(),
				targetAuthor: AUTHOR_A,
				targetRkey: rkey,
				emoji: "tada",
			},
		]);

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 10 });
		const reactions = page.messages[0]?.reactions ?? [];

		const thumbsup = reactions.find((reaction) => reaction.emoji === "thumbsup");

		expect(thumbsup).toMatchObject({ count: 2, viewerReacted: true });
		expect(thumbsup?.reactors).toEqual(expect.arrayContaining([AUTHOR_A, AUTHOR_B]));

		const tada = reactions.find((reaction) => reaction.emoji === "tada");

		expect(tada).toMatchObject({ count: 1, viewerReacted: true, reactors: [AUTHOR_B] });
	});

	it("orders reactions by the earliest reaction to each emoji", async () => {
		const rkey = nextTid();

		await putMessage(rkey);

		const react = (author: string, emoji: string) => {
			return {
				space: SPACE,
				author,
				rkey: nextTid(),
				targetAuthor: AUTHOR_A,
				targetRkey: rkey,
				emoji,
			};
		};

		await database.db
			.insert(database.tables.reactions)
			.values([
				react(AUTHOR_A, "zap"),
				react(AUTHOR_A, "tada"),
				react(AUTHOR_B, "airplane"),
				react(AUTHOR_B, "zap"),
			]);

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 10 });

		expect(page.messages[0]?.reactions.map((reaction) => reaction.emoji)).toEqual([
			"zap",
			"tada",
			"airplane",
		]);

		const first = await views.reactions(SPACE, AUTHOR_A, rkey, AUTHOR_B, { limit: 2 });

		expect(first?.reactions.map((reaction) => reaction.emoji)).toEqual(["zap", "tada"]);
		expect(first?.cursor).toBeDefined();

		const rest = await views.reactions(SPACE, AUTHOR_A, rkey, AUTHOR_B, {
			limit: 2,
			cursor: first?.cursor,
		});

		expect(rest?.reactions.map((reaction) => reaction.emoji)).toEqual(["airplane"]);
		expect(rest?.cursor).toBeUndefined();
	});

	it("leaves out reactions on other messages by the same authors", async () => {
		const older = nextTid();
		const shown = nextTid();
		const other = nextTid();

		await putMessage(older);
		await putMessage(shown);
		await putMessage(other, { author: AUTHOR_B });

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
				author: AUTHOR_A,
				rkey: nextTid(),
				targetAuthor: AUTHOR_B,
				targetRkey: shown,
				emoji: "tada",
			},
			{
				space: SPACE,
				author: AUTHOR_B,
				rkey: nextTid(),
				targetAuthor: AUTHOR_A,
				targetRkey: shown,
				emoji: "eyes",
			},
		]);

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 2 });
		const byRkey = new Map(page.messages.map((message) => [message.rkey, message]));

		expect([...byRkey.keys()]).toEqual([other, shown]);
		expect(byRkey.get(shown)?.reactions.map((reaction) => reaction.emoji)).toEqual(["eyes"]);
		expect(byRkey.get(other)?.reactions).toEqual([]);
	});

	it("reports the earliest emoji record named for a custom reaction", async () => {
		const rkey = nextTid();

		await putMessage(rkey);

		const first = { uri: `at://${AUTHOR_A}/social.colibri.beta.emoji/3lkemoji1` };
		const later = { uri: `at://${AUTHOR_B}/social.colibri.beta.emoji/3lkemoji2` };

		const reaction = (author: string, customEmoji?: { uri: string }) => {
			return {
				space: SPACE,
				author,
				rkey: nextTid(),
				targetAuthor: AUTHOR_A,
				targetRkey: rkey,
				emoji: ":party:",
				customEmoji,
			};
		};

		await database.db
			.insert(database.tables.reactions)
			.values([reaction(AUTHOR_A, first), reaction(AUTHOR_B, later)]);

		await database.db.insert(database.tables.reactions).values({
			space: SPACE,
			author: AUTHOR_B,
			rkey: nextTid(),
			targetAuthor: AUTHOR_A,
			targetRkey: rkey,
			emoji: "tada",
		});

		const page = await views.messages(SPACE, AUTHOR_B, { limit: 10 });
		const reactions = page.messages[0]?.reactions ?? [];

		expect(reactions.find((entry) => entry.emoji === ":party:")?.customEmoji).toEqual(first);
		expect(reactions.find((entry) => entry.emoji === "tada")?.customEmoji).toBeUndefined();
	});

	it("counts bridged reactors apart from Colibri reactors", async () => {
		const rkey = nextTid();

		await putMessage(rkey);

		const bridgedReaction = (remoteId: string) => {
			return {
				space: SPACE,
				author: COMMUNITY,
				rkey: nextTid(),
				targetAuthor: AUTHOR_A,
				targetRkey: rkey,
				emoji: "thumbsup",
				bridgedFrom: `3lkbridgeaaaa ${remoteId}`,
				bridged: { registration: "3lkbridgeaaaa", platform: "chat", remoteId, name: remoteId },
			};
		};

		await database.db.insert(database.tables.reactions).values([
			bridgedReaction("alice-1"),
			bridgedReaction("bob-1"),
			{
				space: SPACE,
				author: AUTHOR_B,
				rkey: nextTid(),
				targetAuthor: AUTHOR_A,
				targetRkey: rkey,
				emoji: "thumbsup",
			},
		]);

		const [message] = (await views.messages(SPACE, COMMUNITY, { limit: 10 })).messages;
		const [thumbsup] = message?.reactions ?? [];

		expect(thumbsup).toMatchObject({ count: 3, reactors: [AUTHOR_B], viewerReacted: false });

		expect(thumbsup?.bridgedReactors?.map((reactor) => reactor.remoteId).sort()).toEqual([
			"alice-1",
			"bob-1",
		]);
	});
});
