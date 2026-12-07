import type { Database } from "@colibri-social/appview-db";
import { and, count, eq, lt, notExists } from "drizzle-orm";

const BRIDGE_STATS_TTL_MS = 60 * 1000;
const ROOMS_GRACE_MS = 5 * 60 * 1000;
const BACKFILL_STALL_MS = 30 * 60 * 1000;

type BridgeRegistrationCount = {
	bridge: string;
	platform: string;
	state: "enabled" | "paused";
	count: number;
};

export type BridgeCount = {
	bridge: string;
	count: number;
};

type BridgeBackfillCount = BridgeCount & { state: string };

export type BridgeStats = {
	registrations: BridgeRegistrationCount[];
	withoutRooms: BridgeCount[];
	backfills: BridgeBackfillCount[];
	stalledBackfills: BridgeCount[];
};

export type BridgeStatsOptions = {
	ttlMs?: number;
	now?: () => number;
};

const tally = <T>(rows: T[], keyOf: (row: T) => string): [T, number][] => {
	const groups = new Map<string, [T, number]>();

	for (const row of rows) {
		const key = keyOf(row);
		const group = groups.get(key);

		if (group) group[1]++;
		else groups.set(key, [row, 1]);
	}

	return [...groups.values()];
};

export const createBridgeStats = (database: Database, options: BridgeStatsOptions = {}) => {
	const { db, tables } = database;
	const registrations = tables.bridgeRegistrations;
	const rooms = tables.bridgeRemoteRooms;
	const backfills = tables.bridgeBackfills;
	const ttl = options.ttlMs ?? BRIDGE_STATS_TTL_MS;
	const now = options.now ?? Date.now;
	let cached: { at: number; stats: Promise<BridgeStats> } | undefined;

	const backfillOwner = and(
		eq(backfills.community, registrations.community),
		eq(backfills.registration, registrations.id),
	);

	const measure = async (): Promise<BridgeStats> => {
		const at = now();
		const roomsDue = new Date(at - ROOMS_GRACE_MS).toISOString();
		const stalledBefore = new Date(at - BACKFILL_STALL_MS).toISOString();

		const registrationRows = await db
			.select({
				bridge: registrations.bridge,
				platform: registrations.platform,
				enabled: registrations.enabled,
				count: count(),
			})
			.from(registrations)
			.groupBy(registrations.bridge, registrations.platform, registrations.enabled);

		const withoutRooms = await db
			.select({ bridge: registrations.bridge, count: count() })
			.from(registrations)
			.where(
				and(
					lt(registrations.createdAt, roomsDue),
					notExists(
						db
							.select({ room: rooms.remoteRoom })
							.from(rooms)
							.where(
								and(
									eq(rooms.community, registrations.community),
									eq(rooms.registration, registrations.id),
								),
							),
					),
				),
			)
			.groupBy(registrations.bridge);

		const backfillRows = await db
			.select({
				bridge: registrations.bridge,
				links: registrations.links,
				channel: backfills.channel,
				requestedAt: backfills.requestedAt,
				state: backfills.state,
				updatedAt: backfills.updatedAt,
			})
			.from(backfills)
			.innerJoin(registrations, backfillOwner);

		const requested = backfillRows.filter((row) => {
			return row.links.some(
				(link) => link.channel === row.channel && link.backfill?.requestedAt === row.requestedAt,
			);
		});

		const stalled = requested.filter((row) => {
			return row.state === "running" && row.updatedAt < stalledBefore;
		});

		return {
			registrations: registrationRows.map((row) => ({
				bridge: row.bridge,
				platform: row.platform,
				state: row.enabled ? "enabled" : "paused",
				count: Number(row.count),
			})),
			withoutRooms: withoutRooms.map((row) => ({ bridge: row.bridge, count: Number(row.count) })),
			backfills: tally(requested, (row) => `${row.bridge} ${row.state}`).map(([row, total]) => ({
				bridge: row.bridge,
				state: row.state,
				count: total,
			})),
			stalledBackfills: tally(stalled, (row) => row.bridge).map(([row, total]) => ({
				bridge: row.bridge,
				count: total,
			})),
		};
	};

	return {
		read: (): Promise<BridgeStats> => {
			if (cached && now() - cached.at < ttl) return cached.stats;

			const result = measure();

			cached = { at: now(), stats: result };

			result.catch(() => {
				if (cached?.stats === result) cached = undefined;
			});

			return result;
		},
	};
};
