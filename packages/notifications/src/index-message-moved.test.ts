import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { COLLECTIONS, channelSpace, LABEL_VALUES, threadSpace } from "@colibri-social/lexicons";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NotificationDeps } from "./deps.js";
import { indexMessage } from "./index-message.js";

const COMMUNITY = "did:plc:community0000000000000000";
const CHANNEL = channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkchannel1");
const THREAD = threadSpace(COMMUNITY, "3lkthread1");
const AUTHOR = "did:plc:author00000000000000000000";
const MOVED = "did:plc:moved000000000000000000000";
const NOW = "2026-08-23T00:00:00.000Z";

let database: TestDatabase;
let deps: NotificationDeps;

const member = async (did: string) => {
	await database.db.insert(database.tables.members).values({
		community: COMMUNITY,
		did,
		roles: [],
		joinedAt: NOW,
	});

	await database.db.insert(database.tables.actorSettings).values({
		did,
		notificationLevel: "all",
	});
};

const moveIntoThread = async (author: string, rkey: string) => {
	await database.db.insert(database.tables.labels).values({
		space: CHANNEL,
		src: COMMUNITY,
		rkey: `label-${rkey}`,
		subjectDid: author,
		subjectCollection: COLLECTIONS.message,
		subjectRkey: rkey,
		val: LABEL_VALUES.moved,
		destination: THREAD,
		batch: "3lkbatch0001",
		createdAt: NOW,
	});
};

const sendInThread = (rkey: string) => {
	return indexMessage(deps, {
		space: THREAD,
		community: COMMUNITY,
		author: AUTHOR,
		rkey,
		facets: [],
		parentAuthor: null,
		parentRkey: null,
	});
};

const recipientsOf = (rows: readonly { recipient: string }[]) => {
	return rows.map((row) => row.recipient);
};

beforeEach(async () => {
	database = await openTestDatabase();

	deps = {
		db: database.db,
		tables: database.tables,
		now: () => NOW,
		mayRead: async () => true,
	};

	await member(AUTHOR);
	await member(MOVED);
	await moveIntoThread(MOVED, "3lkmovedmsg1");
});

afterEach(async () => {
	await database.destroy();
});

describe("indexMessage for a thread with moved-in messages", () => {
	it("notifies the author of a message moved into the thread", async () => {
		expect(recipientsOf(await sendInThread("3lkthreadmsg1"))).toEqual([MOVED]);
	});

	it("leaves out a moved author who left the thread", async () => {
		await database.db
			.insert(database.tables.leftThreads)
			.values({ did: MOVED, space: THREAD, leftAt: NOW });

		expect(await sendInThread("3lkthreadmsg2")).toEqual([]);
	});
});
