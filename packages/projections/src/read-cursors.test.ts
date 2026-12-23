import { SPACE_TYPES } from "@colibri-social/lexicons";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	COMMUNITY,
	closeProjectionFixture,
	database,
	deps,
	MEMBER,
	NOW,
	OUTSIDER,
	openProjectionFixture,
	TEXT_CHANNEL,
	THREAD,
} from "./apply-test-helpers.js";
import { mergeReadCursors, placedCursor } from "./read-cursors.js";

const CHANNEL_SKEY = "3lkchannel1";
const THREAD_SKEY = "3lkthread1";
const RKEY = "3lkaaaaaaaaa4";
const PLACEMENT = "3lkaaaaaaaaa6";

const insertMessage = async (space: string, placement = PLACEMENT, author = OUTSIDER) => {
	await database.db.insert(database.tables.messages).values({
		space,
		author,
		rkey: RKEY,
		placement,
		community: COMMUNITY,
		text: "hello",
		createdAt: NOW,
		fromLegacyRepo: false,
		indexedAt: NOW,
	});
};

const merge = (channel: string, cursor: string) => {
	return mergeReadCursors(deps, MEMBER, COMMUNITY, [{ channel, cursor }]);
};

beforeEach(async () => {
	await openProjectionFixture();

	await database.db.insert(database.tables.channels).values({
		space: TEXT_CHANNEL,
		community: COMMUNITY,
		spaceType: SPACE_TYPES.channelText,
		skey: CHANNEL_SKEY,
		name: "general",
	});

	await database.db.insert(database.tables.threads).values({
		space: THREAD,
		community: COMMUNITY,
		channel: TEXT_CHANNEL,
		skey: THREAD_SKEY,
		name: "side conversation",
		createdBy: OUTSIDER,
		createdAt: NOW,
		visibleToRoles: [],
		visibleToMembers: [],
		lastActivityAt: NOW,
		indexedAt: NOW,
	});
});

afterEach(closeProjectionFixture);

describe("mergeReadCursors", () => {
	it("raises a message key to the placement of its message", async () => {
		await insertMessage(TEXT_CHANNEL);

		expect(await merge(CHANNEL_SKEY, RKEY)).toEqual([{ channel: CHANNEL_SKEY, cursor: PLACEMENT }]);
	});

	it("raises a message key in a thread", async () => {
		await insertMessage(THREAD);

		expect(await merge(THREAD_SKEY, RKEY)).toEqual([{ channel: THREAD_SKEY, cursor: PLACEMENT }]);
	});

	it("ignores a message with the same key in another channel", async () => {
		await insertMessage(THREAD);

		expect(await merge(CHANNEL_SKEY, RKEY)).toEqual([{ channel: CHANNEL_SKEY, cursor: RKEY }]);
	});

	it("never lowers a cursor to an earlier placement", async () => {
		await insertMessage(TEXT_CHANNEL, "3lkaaaaaaaaa2");

		expect(await merge(CHANNEL_SKEY, RKEY)).toEqual([{ channel: CHANNEL_SKEY, cursor: RKEY }]);
	});

	it("takes the latest placement when two authors share a key", async () => {
		await insertMessage(TEXT_CHANNEL);
		await insertMessage(TEXT_CHANNEL, "3lkaaaaaaaaa5", MEMBER);

		expect(await merge(CHANNEL_SKEY, RKEY)).toEqual([{ channel: CHANNEL_SKEY, cursor: PLACEMENT }]);
	});

	it("repairs a stored message key when it's sent again", async () => {
		await insertMessage(TEXT_CHANNEL);

		await database.db.insert(database.tables.readCursors).values({
			did: MEMBER,
			community: COMMUNITY,
			channel: CHANNEL_SKEY,
			cursor: RKEY,
		});

		expect(await merge(CHANNEL_SKEY, RKEY)).toEqual([{ channel: CHANNEL_SKEY, cursor: PLACEMENT }]);
		expect(await merge(CHANNEL_SKEY, RKEY)).toEqual([]);

		expect(await database.db.select().from(database.tables.readCursors)).toMatchObject([
			{ channel: CHANNEL_SKEY, cursor: PLACEMENT },
		]);
	});
});

describe("placedCursor", () => {
	it("keeps a cursor that matches no message", async () => {
		expect(await placedCursor(deps, { space: TEXT_CHANNEL, cursor: RKEY })).toBe(RKEY);
	});
});
