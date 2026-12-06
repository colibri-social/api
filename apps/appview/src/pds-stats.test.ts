import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PdsSoftware } from "./pds-software.js";
import { createPdsStats, operatorOf } from "./pds-stats.js";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const SOFTWARE: Record<string, PdsSoftware> = {
	"https://morel.us-east.host.bsky.network": "Bluesky",
	"https://shimeji.us-east.host.bsky.network": "Bluesky",
	"https://eurosky.social": "Spaces PDS",
	"https://pds.example.co.uk": "Reference PDS",
	"https://tranquil.farm": "Tranquil",
};

let database: TestDatabase;

const lookup = async (pds: string) => {
	return SOFTWARE[pds] ?? "other";
};

const ago = (days: number) => {
	return new Date(NOW - days * DAY_MS).toISOString();
};

const seed = async (
	users: { did: string; pds: string | null; days: number; online?: boolean }[],
) => {
	const { db, tables } = database;

	await db.insert(tables.userPresence).values(
		users.map((user) => ({
			did: user.did,
			derivedState: user.online ? ("online" as const) : ("offline" as const),
			updatedAt: ago(user.days),
		})),
	);

	await db.insert(tables.identityCache).values(
		users.map((user) => ({
			did: user.did,
			pds: user.pds,
			fetchedAt: ago(0),
		})),
	);
};

beforeEach(async () => {
	database = await openTestDatabase();
});

afterEach(async () => {
	await database.destroy();
});

describe("operatorOf", () => {
	it("uses the registrable domain and folds Bluesky hosts", () => {
		expect(operatorOf("https://pds.example.co.uk")).toBe("example.co.uk");
		expect(operatorOf("https://eurosky.social")).toBe("eurosky.social");

		expect(operatorOf("https://morel.us-east.host.bsky.network")).toBe("Bluesky");

		expect(operatorOf("http://10.0.0.4:2583")).toBe("10.0.0.4");
		expect(operatorOf("not a url")).toBe("other");
	});
});

describe("createPdsStats", () => {
	it("counts users active in 30 days by software and operator", async () => {
		await seed([
			{ did: "did:plc:a", pds: "https://morel.us-east.host.bsky.network", days: 1 },
			{ did: "did:plc:b", pds: "https://shimeji.us-east.host.bsky.network", days: 29 },
			{ did: "did:plc:c", pds: "https://eurosky.social", days: 2 },
			{ did: "did:plc:d", pds: "https://pds.example.co.uk", days: 60, online: true },
			{ did: "did:plc:e", pds: "https://tranquil.farm", days: 45 },
			{ did: "did:plc:f", pds: null, days: 1 },
		]);

		const stats = createPdsStats(database, { lookup, now: () => NOW });

		expect(await stats.refresh()).toEqual(
			expect.arrayContaining([
				{ software: "Bluesky", operator: "Bluesky", count: 2 },
				{ software: "Spaces PDS", operator: "eurosky.social", count: 1 },
				{ software: "Reference PDS", operator: "example.co.uk", count: 1 },
			]),
		);

		expect(await stats.refresh()).toHaveLength(3);
	});

	it("folds operators past the top list into other", async () => {
		await seed([
			{ did: "did:plc:a", pds: "https://eurosky.social", days: 1 },
			{ did: "did:plc:b", pds: "https://eurosky.social", days: 1 },
			{ did: "did:plc:c", pds: "https://pds.example.co.uk", days: 1 },
			{ did: "did:plc:d", pds: "https://tranquil.farm", days: 1 },
		]);

		const stats = createPdsStats(database, {
			lookup,
			now: () => NOW,
			topOperators: 1,
		});

		expect(await stats.refresh()).toEqual(
			expect.arrayContaining([
				{ software: "Spaces PDS", operator: "eurosky.social", count: 2 },
				{ software: "Reference PDS", operator: "other", count: 1 },
				{ software: "Tranquil", operator: "other", count: 1 },
			]),
		);
	});

	it("serves the last result and refreshes in the background after the TTL", async () => {
		let clock = NOW;

		await seed([{ did: "did:plc:a", pds: "https://eurosky.social", days: 1 }]);

		const stats = createPdsStats(database, {
			lookup,
			ttlMs: 1_000,
			now: () => clock,
		});

		expect(stats.read()).toEqual([]);

		await stats.refresh();

		expect(stats.read()).toEqual([
			{ software: "Spaces PDS", operator: "eurosky.social", count: 1 },
		]);

		await seed([{ did: "did:plc:b", pds: "https://eurosky.social", days: 1 }]);

		expect(stats.read()[0]?.count).toBe(1);

		clock += 1_000;

		await vi.waitFor(() => expect(stats.read()[0]?.count).toBe(2));
	});
});
