import { channelSpace, SPACE_TYPES } from "@colibri-social/lexicons";
import { nextTid } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	AUTHOR_A,
	AUTHOR_B,
	COMMUNITY,
	closeChannelFixture,
	ctx,
	database,
	NOW,
	openChannelFixture,
	SPACE,
} from "./channel-test-helpers.js";
import { newestMessages } from "./newest-messages.js";
import { recentParticipants } from "./thread-state.js";

const OTHER = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkothertest00");
const EMPTY = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkemptytest00");

const put = async (space: string, author: string): Promise<string> => {
	const rkey = nextTid();

	await database.db.insert(database.tables.messages).values({
		space,
		author,
		rkey,
		placement: rkey,
		community: COMMUNITY,
		text: "hello",
		createdAt: NOW,
		indexedAt: NOW,
	});

	return rkey;
};

beforeEach(openChannelFixture);
afterEach(closeChannelFixture);

describe("newestMessages", () => {
	it("loads the newest messages of each space, newest first", async () => {
		await put(SPACE, AUTHOR_A);

		const second = await put(SPACE, AUTHOR_A);
		const third = await put(SPACE, AUTHOR_B);
		const only = await put(OTHER, AUTHOR_B);
		const newest = await newestMessages(database, [SPACE, OTHER, EMPTY, SPACE], 2);

		expect(newest.get(SPACE)?.map((row) => row.rkey)).toEqual([third, second]);
		expect(newest.get(OTHER)?.map((row) => row.rkey)).toEqual([only]);
		expect(newest.get(EMPTY)).toBeUndefined();
	});

	it("loads nothing without spaces", async () => {
		expect(await newestMessages(database, [], 2)).toEqual(new Map());
	});
});

describe("recentParticipants", () => {
	it("lists the latest authors of each space once", async () => {
		await put(SPACE, AUTHOR_B);
		await put(SPACE, AUTHOR_A);
		await put(SPACE, AUTHOR_A);
		await put(OTHER, AUTHOR_B);

		expect(await recentParticipants(ctx, [SPACE, OTHER, EMPTY])).toEqual(
			new Map([
				[SPACE, [AUTHOR_A, AUTHOR_B]],
				[OTHER, [AUTHOR_B]],
				[EMPTY, []],
			]),
		);
	});
});
