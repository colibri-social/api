import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { createEmojiRegistry, type EmojiProvider } from "@colibri-social/emoji";
import type { PdsClient } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "../context.js";
import { backfillEmoji, ensureEmojiTracked, forgetEmojiRefreshes } from "./backfill.js";
import { loadCatalog } from "./catalog.js";

const OWNER = "did:plc:owner";
const COLLECTION = "test.items.emoji";
const NOW = "2026-10-18T00:00:00.000Z";
const BLOB = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiibsojllbf5xhqzy6a";

const provider: EmojiProvider = {
	id: "test.items",
	collections: { item: COLLECTION },
	maxImageBytes: 1000,
	imageTypes: new Set(["image/png"]),
	parseItem: (value) =>
		typeof value === "object" && value !== null && "label" in value
			? {
					name: String((value as { label: unknown }).label),
					images: [{ cid: BLOB, format: "png", animated: false }],
					createdAt: NOW,
				}
			: null,
	buildItem: ({ name, newKey }) => ({
		collection: COLLECTION,
		rkey: newKey(),
		record: { label: name },
	}),
	renameItem: ({ rkey, record, name }) => ({
		collection: COLLECTION,
		rkey,
		record: { ...record, label: name },
	}),
};

const registry = createEmojiRegistry([provider], provider.id);

let database: TestDatabase;
let ctx: AppContext;

const listing = (labels: Record<string, string>) => {
	let calls = 0;

	const client = {
		listPublicRecords: async (_repo: string, collection: string) => {
			calls += 1;

			if (collection !== COLLECTION) return { records: [] };

			return {
				records: Object.entries(labels).map(([rkey, label]) => ({
					uri: `at://${OWNER}/${COLLECTION}/${rkey}`,
					cid: `cid-${rkey}-${label}`,
					value: { label },
				})),
			};
		},
	} as unknown as PdsClient;

	return { client, calls: () => calls };
};

const indexedAt = async (rkey: string) => {
	const [row] = await database.db
		.select({ indexedAt: database.tables.emojiItems.indexedAt })
		.from(database.tables.emojiItems)
		.where(eq(database.tables.emojiItems.rkey, rkey));

	return row?.indexedAt;
};

beforeEach(async () => {
	database = await openTestDatabase();
	ctx = { database } as unknown as AppContext;
	forgetEmojiRefreshes();
});

afterEach(async () => {
	await database.destroy();
});

describe("backfillEmoji", () => {
	it("stores every listed record in one pass", async () => {
		const labels = Object.fromEntries(
			Array.from({ length: 150 }, (_, index) => [`e${index}`, `n${index}`]),
		);

		await backfillEmoji(ctx, OWNER, registry, listing(labels).client);

		const catalog = await loadCatalog(ctx, OWNER, registry);

		expect(catalog.emojis).toHaveLength(150);
	});

	it("rewrites only records whose content changed", async () => {
		await backfillEmoji(ctx, OWNER, registry, listing({ a: "one", b: "two" }).client);

		const before = { a: await indexedAt("a"), b: await indexedAt("b") };

		await new Promise((resolve) => setTimeout(resolve, 5));
		await backfillEmoji(ctx, OWNER, registry, listing({ a: "one", b: "changed" }).client);

		expect(await indexedAt("a")).toBe(before.a);
		expect(await indexedAt("b")).not.toBe(before.b);

		const names = (await loadCatalog(ctx, OWNER, registry)).emojis.map((emoji) => emoji.name);

		expect(names.sort()).toEqual(["changed", "one"]);
	});

	it("shares one run between concurrent backfills of an owner", async () => {
		const pds = listing({ a: "one" });

		await Promise.all([
			backfillEmoji(ctx, OWNER, registry, pds.client),
			backfillEmoji(ctx, OWNER, registry, pds.client),
		]);

		expect(pds.calls()).toBe(registry.collections.length);
	});
});

describe("ensureEmojiTracked", () => {
	it("fails fast for a minute after a failed backfill", async () => {
		let resolves = 0;

		ctx = {
			database,
			identity: {
				resolveDid: async () => {
					resolves += 1;

					throw new Error("plc unavailable");
				},
			},
		} as unknown as AppContext;

		await expect(ensureEmojiTracked(ctx, OWNER, registry)).rejects.toThrow("plc unavailable");
		await expect(ensureEmojiTracked(ctx, OWNER, registry)).rejects.toThrow("plc unavailable");

		expect(resolves).toBe(1);
	});
});
