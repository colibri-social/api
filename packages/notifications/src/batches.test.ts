import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BATCH_ROWS, inBatches } from "./batches.js";

const NOW = "2026-12-22T00:00:00.000Z";

let database: TestDatabase;

const didsOf = (count: number) => {
	return Array.from({ length: count }, (_, index) => `did:plc:member${index}`);
};

const saveMembers = (dids: readonly string[], failAt?: number) => {
	const { members } = database.tables;
	let writes = 0;

	return inBatches(database.db, dids, async (db, batch) => {
		writes += 1;

		if (writes === failAt) throw new Error("the database is on fire");

		return db
			.insert(members)
			.values(batch.map((did) => ({ community: "did:plc:c", did, roles: [], joinedAt: NOW })))
			.returning({ did: members.did });
	});
};

const savedCount = () => {
	return database.db.$count(database.tables.members);
};

beforeEach(async () => {
	database = await openTestDatabase();
});

afterEach(async () => {
	await database.destroy();
});

describe("inBatches", () => {
	it("writes every row once and returns the results of all batches", async () => {
		const dids = didsOf(2 * BATCH_ROWS + 1);
		const saved = await saveMembers(dids);

		expect(saved.map((row) => row.did).sort()).toEqual([...dids].sort());
		expect(await savedCount()).toBe(dids.length);
	});

	it("keeps nothing when a later batch fails", async () => {
		await expect(saveMembers(didsOf(BATCH_ROWS + 1), 2)).rejects.toThrow("the database is on fire");

		expect(await savedCount()).toBe(0);
	});
});
