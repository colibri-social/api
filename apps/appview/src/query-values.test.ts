import { openTestDatabase, runRaw, type TestDatabase } from "@colibri-social/appview-db";
import { DrizzleQueryError, inArray, sql } from "drizzle-orm";
import { pino, stdSerializers } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dropQueryValues, withoutQueryValues } from "./query-values.js";

const DIDS = Array.from({ length: 1_000 }, (_, index) => `did:plc:member${index}`);

let database: TestDatabase;
let lines: string[];

const logger = () => {
	return pino(
		{
			serializers: {
				err: withoutQueryValues(stdSerializers.err),
				error: withoutQueryValues(stdSerializers.errWithCause),
			},
		},
		{ write: (line: string) => void lines.push(line) },
	);
};

const failedQuery = async (): Promise<Error> => {
	const { identityCache } = database.tables;

	await runRaw(database, sql`drop table identity_cache`);

	try {
		await database.db.select().from(identityCache).where(inArray(identityCache.did, DIDS));
	} catch (error) {
		return error as Error;
	}

	throw new Error("the query succeeded");
};

const refusedInsert = () => {
	const cause = Object.assign(new Error("null value in column violates not-null constraint"), {
		code: "23502",
		detail: "Failing row contains (secret text, null).",
	});

	return new DrizzleQueryError(
		"insert into messages values ($1, $2)",
		["secret text\n    at line two", null],
		cause,
	);
};

beforeEach(async () => {
	database = await openTestDatabase();
	lines = [];
});

afterEach(async () => {
	await database.destroy();
});

describe("withoutQueryValues", () => {
	it.each(["err", "error"])("logs a failed query under %s without its values", async (key) => {
		const failure = await failedQuery();

		expect(failure.message).toContain("did:plc:member999");

		logger().warn({ [key]: failure }, "sweep.failed");

		expect(lines[0]).not.toContain("did:plc:member");
		expect(lines[0]).toContain("Failed query: select");
		expect(lines[0]).toMatch(/no such table|does not exist/);
		expect(lines[0]).toContain("query-values.test.ts");
	});

	it.each(["err", "error"])("cleans a query error wrapped in others under %s", (key) => {
		const wrapped = new Error("sweep failed", {
			cause: new AggregateError([refusedInsert()], "two attempts failed"),
		});

		logger().warn({ [key]: wrapped }, "sweep.failed");
		logger().warn({ [key]: new Error("outer", { cause: refusedInsert() }) }, "sweep.failed");

		expect(lines.join()).not.toContain("secret text");
		expect(lines.join()).not.toContain("line two");
		expect(lines[1]).toContain("insert into messages");
		expect(lines[1]).toContain("violates not-null constraint");
	});

	it("leaves the error itself and other errors unchanged", () => {
		const failure = refusedInsert();
		const serialize = withoutQueryValues(stdSerializers.err);
		const other = Object.assign(new Error("boom"), { detail: "kept", params: ["kept"] });

		serialize(failure);

		expect(failure.params).toHaveLength(2);
		expect(failure.message).toContain("secret text");
		expect(serialize(other)).toEqual(stdSerializers.err(other));
	});
});

describe("dropQueryValues", () => {
	it("cuts the values from every reported exception", () => {
		const event = {
			exception: {
				values: [
					{ type: "Error", value: refusedInsert().message },
					{ type: "Error", value: "request\nparams: kept" },
				],
			},
		};

		expect(dropQueryValues(event).exception.values).toEqual([
			{ type: "Error", value: "Failed query: insert into messages values ($1, $2)" },
			{ type: "Error", value: "request\nparams: kept" },
		]);
	});

	it("passes on an event without exceptions", () => {
		expect(dropQueryValues({})).toEqual({});
	});
});
