import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { channelSpace, threadSpace } from "@colibri-social/lexicons";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NotificationDeps } from "./deps.js";
import { type IndexMessageInput, indexMessage } from "./index-message.js";

const COMMUNITY = "did:plc:community0000000000000000";
const CHANNEL = channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkchannel1");
const THREAD = threadSpace(COMMUNITY, "3lkthread1");
const AUTHOR = "did:plc:author00000000000000000000";
const ALICE = "did:plc:alice000000000000000000000";
const BOB = "did:plc:bob00000000000000000000000";
const PLAIN = "did:plc:plain00000000000000000000";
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

	await database.db.insert(database.tables.pushSubscriptions).values({
		id: `push-${did}`,
		actor: did,
		provider: "fcm",
		platform: "android",
		token: `token-${did}`,
		createdAt: NOW,
	});
};

const mentionFacet = (did: string) => {
	return {
		index: { byteStart: 0, byteEnd: 1 },
		features: [{ $type: "social.colibri.beta.richtext.facet#mention", did }],
	};
};

const send = (mentions: readonly string[], extra: Partial<IndexMessageInput> = {}) => {
	return indexMessage(deps, {
		space: CHANNEL,
		community: COMMUNITY,
		author: AUTHOR,
		rkey: "3lkmsg1",
		facets: mentions.map(mentionFacet),
		parentAuthor: null,
		parentRkey: null,
		...extra,
	});
};

const recipientsOf = (rows: readonly { recipient: string }[]) => {
	return rows.map((row) => row.recipient).sort();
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
	await member(ALICE);
	await member(BOB);
});

afterEach(async () => {
	await database.destroy();
});

describe("indexMessage on edits", () => {
	it("does not ping a mention again when the edit carries updatedAt", async () => {
		expect(recipientsOf(await send([ALICE]))).toEqual([ALICE]);
		expect(await send([ALICE], { edited: true })).toEqual([]);
	});

	it("does not ping anyone again for a PDS edit without updatedAt", async () => {
		await member(PLAIN);

		await database.db
			.insert(database.tables.actorSettings)
			.values({ did: PLAIN, notificationLevel: "all" });

		expect(recipientsOf(await send([ALICE]))).toEqual([ALICE, PLAIN]);
		expect(await send([ALICE])).toEqual([]);
	});

	it("pings only the mention an edit adds", async () => {
		await send([ALICE]);

		expect(recipientsOf(await send([ALICE, BOB], { edited: true }))).toEqual([BOB]);
	});

	it("does not ping again after the first notification was pruned", async () => {
		await send([ALICE]);
		await database.db.delete(database.tables.notifications);

		expect(await send([ALICE], { edited: true })).toEqual([]);
	});

	it("does not ping a mention who was watching the channel when it was sent", async () => {
		await database.db.insert(database.tables.presenceConnections).values({
			id: "alice-watching",
			did: ALICE,
			viewingChannel: CHANNEL,
			seenAt: NOW,
		});

		expect(await send([ALICE])).toEqual([]);

		await database.db.delete(database.tables.presenceConnections);

		expect(await send([ALICE], { edited: true })).toEqual([]);
	});

	it("does not bring a thread leaver back for a mention re-sent by an edit", async () => {
		const leftRows = () => {
			return database.db
				.select()
				.from(database.tables.leftThreads)
				.where(eq(database.tables.leftThreads.did, ALICE));
		};

		await send([ALICE], { space: THREAD });

		await database.db
			.insert(database.tables.leftThreads)
			.values({ did: ALICE, space: THREAD, leftAt: NOW });

		expect(await send([ALICE], { space: THREAD, edited: true })).toEqual([]);
		expect(await leftRows()).toHaveLength(1);
	});
});
