import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { channelSpace, SPACE_TYPES } from "@colibri-social/lexicons";
import { tidAt, tidPlus } from "@colibri-social/space";
import { asc } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { repairReplyPlacements } from "./repair-reply-placements.js";

const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
const MEMBER = "did:plc:memberxxxxxxxxxxxxxxxxxxxxx";
const OTHER = "did:plc:otherxxxxxxxxxxxxxxxxxxxxxx";
const CHANNEL = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannel001");
const NOW = "2026-10-23T12:00:00.000Z";
const PARENT = tidAt("2026-10-23T11:00:44.000Z", "parent");
const REPLY = tidAt("2026-10-23T11:00:09.000Z", "reply");
const NESTED = tidAt("2026-10-23T11:00:20.000Z", "nested");
const silent = { info: () => {} };

let database: TestDatabase;

const insertMessage = (author: string, rkey: string, parent?: { author: string; rkey: string }) => {
	return database.db.insert(database.tables.messages).values({
		space: CHANNEL,
		author,
		rkey,
		placement: rkey,
		community: COMMUNITY,
		text: "hi",
		parentAuthor: parent?.author ?? null,
		parentRkey: parent?.rkey ?? null,
		createdAt: NOW,
		indexedAt: NOW,
	});
};

const order = async () => {
	return database.db
		.select({ rkey: database.tables.messages.rkey, placement: database.tables.messages.placement })
		.from(database.tables.messages)
		.orderBy(asc(database.tables.messages.placement));
};

beforeEach(async () => {
	database = await openTestDatabase();

	await insertMessage(OTHER, PARENT);
	await insertMessage(MEMBER, REPLY, { author: OTHER, rkey: PARENT });
	await insertMessage(OTHER, NESTED, { author: MEMBER, rkey: REPLY });
});

afterEach(async () => {
	await database.destroy();
});

describe("repairReplyPlacements", () => {
	it("reports replies placed above their parent without changing them", async () => {
		const repaired = await repairReplyPlacements(database, { apply: false, log: silent });

		expect(repaired).toBe(1);
		expect((await order()).map((row) => row.rkey)).toEqual([REPLY, NESTED, PARENT]);
	});

	it("places each reply directly below its parent, down the whole chain", async () => {
		await repairReplyPlacements(database, { apply: true, log: silent });

		expect(await order()).toEqual([
			{ rkey: PARENT, placement: PARENT },
			{ rkey: REPLY, placement: tidPlus(PARENT, 1) },
			{ rkey: NESTED, placement: tidPlus(PARENT, 2) },
		]);
	});
});
