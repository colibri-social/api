import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBridgeStats } from "./bridge-stats.js";

const NOW = Date.parse("2026-12-03T12:00:00.000Z");
const MINUTE_MS = 60 * 1000;
const BRIDGE = "did:web:bridge.test";
const OTHER = "did:web:other.test";

let database: TestDatabase;

const ago = (minutes: number) => {
	return new Date(NOW - minutes * MINUTE_MS).toISOString();
};

const requestedOn = (...channels: string[]) => {
	return channels.map((channel) => ({
		channel,
		remoteRoom: `room-${channel}`,
		remoteName: channel,
		backfill: { requestedAt: ago(120) },
	}));
};

const registration = (
	id: string,
	bridge: string,
	createdMinutesAgo: number,
	enabled = true,
	links: ReturnType<typeof requestedOn> = [],
) => {
	return {
		community: "did:plc:community",
		id,
		bridge,
		platform: "test",
		remoteSpace: `space-${id}`,
		remoteSpaceName: "Space",
		links,
		channels: [],
		enabled,
		mirrorModeration: false,
		createdBy: "did:plc:admin",
		createdAt: ago(createdMinutesAgo),
	};
};

const backfill = (
	registrationId: string,
	channel: string,
	state: "running" | "done" | "failed",
	updatedMinutesAgo: number,
	requestedAt = ago(120),
) => {
	return {
		community: "did:plc:community",
		registration: registrationId,
		channel,
		requestedAt,
		state,
		imported: 0,
		from: ago(10_000),
		until: ago(120),
		updatedAt: ago(updatedMinutesAgo),
	};
};

beforeEach(async () => {
	database = await openTestDatabase();

	const { db, tables } = database;

	await db
		.insert(tables.bridgeRegistrations)
		.values([
			registration("withrooms", BRIDGE, 60, true, requestedOn("c1", "c2", "c3", "c5")),
			registration("norooms", BRIDGE, 30),
			registration("fresh", BRIDGE, 1),
			registration("paused", OTHER, 60, false, requestedOn("c4")),
		]);

	await db.insert(tables.bridgeRemoteRooms).values({
		community: "did:plc:community",
		registration: "withrooms",
		remoteRoom: "room-1",
		name: "general",
		position: 0,
		updatedAt: ago(59),
	});

	await db
		.insert(tables.bridgeBackfills)
		.values([
			backfill("withrooms", "c1", "running", 5),
			backfill("withrooms", "c2", "running", 45),
			backfill("withrooms", "c3", "failed", 600),
			backfill("paused", "c4", "done", 600),
			backfill("withrooms", "c5", "running", 600, ago(900)),
			backfill("withrooms", "c6", "running", 600),
		]);
});

afterEach(async () => {
	await database.destroy();
});

describe("createBridgeStats", () => {
	it("leaves out imports an admin re-requested or whose link is gone", async () => {
		const stats = await createBridgeStats(database, { now: () => NOW }).read();

		expect(stats.stalledBackfills).toEqual([{ bridge: BRIDGE, count: 1 }]);
		expect(stats.backfills).toContainEqual({ bridge: BRIDGE, state: "running", count: 2 });
	});

	it("counts registrations, missing room reports and import states per bridge", async () => {
		const stats = await createBridgeStats(database, { now: () => NOW }).read();

		expect(stats.registrations).toEqual(
			expect.arrayContaining([
				{ bridge: BRIDGE, platform: "test", state: "enabled", count: 3 },
				{ bridge: OTHER, platform: "test", state: "paused", count: 1 },
			]),
		);

		expect(stats.withoutRooms).toEqual(
			expect.arrayContaining([
				{ bridge: BRIDGE, count: 1 },
				{ bridge: OTHER, count: 1 },
			]),
		);

		expect(stats.backfills).toEqual(
			expect.arrayContaining([
				{ bridge: BRIDGE, state: "running", count: 2 },
				{ bridge: BRIDGE, state: "failed", count: 1 },
				{ bridge: OTHER, state: "done", count: 1 },
			]),
		);

		expect(stats.stalledBackfills).toEqual([{ bridge: BRIDGE, count: 1 }]);
	});
});
