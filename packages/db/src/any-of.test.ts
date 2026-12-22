import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anyOf } from "./any-of.js";
import { openTestDatabase, type TestDatabase } from "./testing.js";

const AUTHOR = "did:plc:author";
const BLOCKERS = ["did:plc:alice", "did:plc:bob", `did:web:quote"d,{brace}\\slash.example`];

let database: TestDatabase;

const blockersAmong = async (dids: readonly string[]) => {
	const { blocks } = database.tables;

	const rows = await database.db
		.select({ did: blocks.did })
		.from(blocks)
		.where(and(anyOf(blocks.did, dids), eq(blocks.subject, AUTHOR)));

	return rows.map((row) => row.did).sort();
};

beforeAll(async () => {
	database = await openTestDatabase();

	await database.db.insert(database.tables.blocks).values(
		[...BLOCKERS, "did:plc:carol"].map((did, index) => ({
			did,
			subject: AUTHOR,
			rkey: `3lk${index}`,
			createdAt: "2026-12-22T00:00:00.000Z",
		})),
	);
});

afterAll(async () => {
	await database.destroy();
});

describe("anyOf", () => {
	it("matches nothing for an empty list", async () => {
		expect(await blockersAmong([])).toEqual([]);
	});

	it("matches a single value", async () => {
		expect(await blockersAmong(["did:plc:bob"])).toEqual(["did:plc:bob"]);
	});

	it("matches values with quotes, commas, braces and backslashes", async () => {
		expect(await blockersAmong(BLOCKERS)).toEqual([...BLOCKERS].sort());
	});

	it("takes more values than a query can have parameters", async () => {
		const strangers = Array.from({ length: 70_000 }, (_, index) => `did:plc:member${index}`);

		expect(await blockersAmong([...strangers, "did:plc:alice"])).toEqual(["did:plc:alice"]);
	});
});
