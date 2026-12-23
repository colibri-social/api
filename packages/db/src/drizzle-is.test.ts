import { createRequire } from "node:module";
import * as orm from "drizzle-orm";
import * as pgCore from "drizzle-orm/pg-core";
import * as sqliteCore from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { openDatabase } from "./client.js";

type EntityClass = abstract new (...args: never[]) => unknown;

type Is = (value: unknown, type: EntityClass) => boolean;

const require = createRequire(import.meta.url);
const commonJs = require("drizzle-orm") as typeof orm;

const kindOf = (type: object): unknown => {
	return Reflect.get(type, orm.entityKind);
};

const isEntityClass = (value: unknown): value is EntityClass => {
	return typeof value === "function" && Object.hasOwn(value, orm.entityKind);
};

const walkClassChain: Is = (value, type) => {
	if (!value || typeof value !== "object") return false;

	if (value instanceof type) return true;

	let current = Object.getPrototypeOf(value).constructor;

	while (current) {
		if (orm.entityKind in current && kindOf(current) === kindOf(type)) return true;

		current = Object.getPrototypeOf(current);
	}

	return false;
};

const classes = [
	...new Set([orm, pgCore, sqliteCore].flatMap((module) => Object.values(module))),
].filter(isEntityClass);

const instances = classes.map((type) => Object.create(type.prototype));

const queryParts = (url: string) => {
	const { db, tables } = openDatabase({ url });
	const { messages } = tables;
	const aliased = db.select().from(messages).as("aliased");

	return [
		db,
		messages,
		messages.author,
		aliased,
		aliased.author,
		db.select().from(messages),
		orm.eq(messages.author, "did:plc:alice"),
		orm.sql`${messages.author}`.as("author"),
		orm.sql.placeholder("author"),
	];
};

const values = [
	...instances,
	...queryParts("postgres://user:password@127.0.0.1:1/unused"),
	...queryParts("file::memory:"),
	null,
	undefined,
	"text",
	7,
	{},
	[],
	new Date(0),
	new Map(),
	() => true,
];

describe.each([
	["ES module", orm.is as Is],
	["CommonJS", commonJs.is as Is],
])("cached Drizzle type checks (%s)", (_, is) => {
	it("give the same answers as a walk through the class chain", () => {
		expect(classes.length).toBeGreaterThan(100);

		for (const type of classes) {
			const expected = values.map((value) => walkClassChain(value, type));

			expect(values.map((value) => is(value, type))).toEqual(expected);
			expect(values.map((value) => is(value, type))).toEqual(expected);
		}
	});

	it("read the class chain once for each class", () => {
		let reads = 0;

		class Part {
			readonly name = "part";

			static get [orm.entityKind]() {
				reads += 1;

				return "Part";
			}
		}

		class Other {
			static readonly [orm.entityKind] = "Other";

			readonly name = "other";
		}

		expect(is(new Part(), Other)).toBe(false);

		const readsForFirstCheck = reads;

		expect(readsForFirstCheck).toBeGreaterThan(0);
		expect(is(new Part(), Other)).toBe(false);
		expect(reads).toBe(readsForFirstCheck);
	});

	it("reject a class that isn't from Drizzle every time", () => {
		class Unknown {}

		expect(() => is({}, Unknown)).toThrow("doesn't look like a Drizzle entity");
		expect(() => is({}, Unknown)).toThrow("doesn't look like a Drizzle entity");
	});
});
