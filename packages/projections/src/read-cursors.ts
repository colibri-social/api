import type { Queryable, Schema } from "@colibri-social/appview-db";
import { and, eq, inArray, or, sql } from "drizzle-orm";

export type ReadCursor = { channel: string; cursor: string };

export type ReadPosition = { space: string; cursor: string };

type ReadCursorDeps = { db: Queryable; tables: Schema };

const newestPerChannel = (cursors: readonly ReadCursor[]): Map<string, string> => {
	const newest = new Map<string, string>();

	for (const { channel, cursor } of cursors) {
		const current = newest.get(channel);

		if (current === undefined || cursor > current) newest.set(channel, cursor);
	}

	return newest;
};

const positionKey = ({ space, cursor }: ReadPosition): string => {
	return `${space} ${cursor}`;
};

const placementsOf = async (
	{ db, tables }: ReadCursorDeps,
	positions: readonly ReadPosition[],
): Promise<Map<string, string>> => {
	const placements = new Map<string, string>();

	if (positions.length === 0) return placements;

	const table = tables.messages;

	const rows = await db
		.select({ space: table.space, cursor: table.rkey, placement: table.placement })
		.from(table)
		.where(
			or(
				...positions.map(({ space, cursor }) =>
					and(eq(table.space, space), eq(table.rkey, cursor)),
				),
			),
		);

	for (const row of rows) {
		const key = positionKey(row);
		const current = placements.get(key);

		if (current === undefined || row.placement > current) placements.set(key, row.placement);
	}

	return placements;
};

const raisedTo = (cursor: string, placement: string | undefined): string => {
	return placement !== undefined && placement > cursor ? placement : cursor;
};

export const placedCursor = async (
	deps: ReadCursorDeps,
	position: ReadPosition,
): Promise<string> => {
	const placements = await placementsOf(deps, [position]);

	return raisedTo(position.cursor, placements.get(positionKey(position)));
};

const spacesByChannel = async (
	{ db, tables }: ReadCursorDeps,
	community: string,
	skeys: string[],
): Promise<Map<string, string>> => {
	const { channels, threads } = tables;

	const [channelRows, threadRows] = await Promise.all([
		db
			.select({ skey: channels.skey, space: channels.space })
			.from(channels)
			.where(and(eq(channels.community, community), inArray(channels.skey, skeys))),
		db
			.select({ skey: threads.skey, space: threads.space })
			.from(threads)
			.where(and(eq(threads.community, community), inArray(threads.skey, skeys))),
	]);

	return new Map([...channelRows, ...threadRows].map((row) => [row.skey, row.space]));
};

const placedCursors = async (
	deps: ReadCursorDeps,
	community: string,
	cursors: readonly ReadCursor[],
): Promise<ReadCursor[]> => {
	if (cursors.length === 0) return [];

	const spaces = await spacesByChannel(
		deps,
		community,
		cursors.map((entry) => entry.channel),
	);

	const positionOf = ({ channel, cursor }: ReadCursor): ReadPosition | undefined => {
		const space = spaces.get(channel);

		return space === undefined ? undefined : { space, cursor };
	};

	const placements = await placementsOf(
		deps,
		cursors.flatMap((entry) => positionOf(entry) ?? []),
	);

	return cursors.map((entry) => {
		const position = positionOf(entry);
		const placement = position && placements.get(positionKey(position));

		return { channel: entry.channel, cursor: raisedTo(entry.cursor, placement) };
	});
};

export const mergeReadCursors = async (
	deps: ReadCursorDeps,
	did: string,
	community: string,
	cursors: readonly ReadCursor[],
): Promise<ReadCursor[]> => {
	const newest = newestPerChannel(cursors);

	if (newest.size === 0) return [];

	const table = deps.tables.readCursors;

	const stored = await deps.db
		.select({ channel: table.channel, cursor: table.cursor })
		.from(table)
		.where(
			and(
				eq(table.did, did),
				eq(table.community, community),
				inArray(table.channel, [...newest.keys()]),
			),
		);

	const held = new Map(stored.map((row) => [row.channel, row.cursor]));

	const candidates = [...newest]
		.map(([channel, cursor]) => ({ channel, cursor }))
		.filter(({ channel, cursor }) => cursor >= (held.get(channel) ?? ""));

	const placed = await placedCursors(deps, community, candidates);

	const moved = placed.filter(({ channel, cursor }) => cursor > (held.get(channel) ?? ""));

	if (moved.length === 0) return [];

	await deps.db
		.insert(table)
		.values(moved.map((entry) => ({ did, community, ...entry })))
		.onConflictDoUpdate({
			target: [table.did, table.community, table.channel],
			set: { cursor: sql`excluded.cursor` },
			setWhere: sql`${table.cursor} < excluded.cursor`,
		});

	return moved;
};
