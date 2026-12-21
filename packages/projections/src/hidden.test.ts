import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { COLLECTIONS, LABEL_VALUES } from "@colibri-social/lexicons";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { messageLabelsMany, messageRefKey } from "./hidden.js";
import { movedDestinationsMany, movedIntoMany } from "./moved.js";

const COMMUNITY = "did:plc:7fkdlwjqmzcuvvpjbztkcccc";
const AUTHOR = "did:plc:7fkdlwjqmzcuvvpjbztkaaaa";
const FIRST = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3lkfirst000000`;
const SECOND = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3lksecond00000`;
const THREAD = `at:space/${COMMUNITY}/social.colibri.beta.channel.thread/3lkthread00000`;
const RKEY = "3lkmessage0000";
const NOW = "2026-12-21T00:00:00.000Z";

let database: TestDatabase;
let labelRkey = 0;

beforeEach(async () => {
	database = await openTestDatabase();
});

afterEach(async () => {
	await database.destroy();
});

const putLabel = async (
	space: string,
	val: string,
	extra: { destination?: string; batch?: string } = {},
) => {
	labelRkey += 1;

	await database.db.insert(database.tables.labels).values({
		space,
		src: COMMUNITY,
		rkey: `3lklabel${String(labelRkey).padStart(6, "0")}`,
		subjectDid: AUTHOR,
		subjectCollection: COLLECTIONS.message,
		subjectRkey: RKEY,
		val,
		negated: false,
		destination: extra.destination ?? null,
		batch: extra.batch ?? null,
		createdAt: NOW,
	});
};

describe("batched label lookups", () => {
	it("keeps each space's labels apart when subjects share a key", async () => {
		await putLabel(FIRST, LABEL_VALUES.hidden);

		const subjects = [{ author: AUTHOR, rkey: RKEY }];

		const bySpace = await messageLabelsMany(
			database,
			[
				{ space: FIRST, subjects },
				{ space: SECOND, subjects },
			],
			[COMMUNITY],
		);

		const key = messageRefKey(AUTHOR, RKEY);

		expect(
			bySpace
				.get(FIRST)
				?.get(key)
				?.map((label) => label.val),
		).toEqual([LABEL_VALUES.hidden]);

		expect(bySpace.get(SECOND)?.get(key)).toBeUndefined();
	});

	it("reports moves out of and into each space separately", async () => {
		await putLabel(FIRST, LABEL_VALUES.moved, { destination: THREAD, batch: "3lkbatch000000" });

		const outOf = await movedDestinationsMany(database, [FIRST, SECOND], [COMMUNITY]);

		expect([...(outOf.get(FIRST) ?? [])]).toEqual([[messageRefKey(AUTHOR, RKEY), THREAD]]);
		expect(outOf.get(SECOND)?.size).toBe(0);

		const into = await movedIntoMany(database, [THREAD, SECOND], [COMMUNITY]);

		expect(into.get(THREAD)?.map((entry) => entry.source)).toEqual([FIRST]);
		expect(into.get(SECOND)).toEqual([]);
	});
});
