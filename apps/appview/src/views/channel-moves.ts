import type { Schema } from "@colibri-social/appview-db";
import {
	type MovedMessage,
	messageRefKey,
	movedInto,
	movedIntoMany,
	movedOutOf,
	movedPlacementKey,
	movedPlacements,
	type SuppressionDeps,
} from "@colibri-social/projections";
import { and, eq, or } from "drizzle-orm";

export type MessageRow = Schema["messages"]["$inferSelect"];

export type MessageKey = { author: string; rkey: string };

export type PlacedMessageKey = MessageKey & { space: string };

export type Placed = { row: MessageRow; key: string };

export type MovedIn = { rows: MessageRow[]; placements: Map<string, string> };

type Database = SuppressionDeps;

export const placementRefKey = (row: MessageRow): string => {
	return movedPlacementKey(row.space, row.author, row.rkey);
};

export const byPlacementDesc = (a: Placed, b: Placed): number => {
	return a.key < b.key ? 1 : a.key > b.key ? -1 : 0;
};

export const groupBySpace = (rows: Iterable<MessageRow>): Map<string, MessageRow[]> => {
	const bySpace = new Map<string, MessageRow[]>();

	for (const row of rows) {
		const held = bySpace.get(row.space) ?? [];

		held.push(row);
		bySpace.set(row.space, held);
	}

	return bySpace;
};

export const fetchMessagesByKey = async (
	database: Database,
	space: string,
	keys: MessageKey[],
): Promise<Map<string, MessageRow>> => {
	const unique = [
		...new Map(keys.map((key) => [messageRefKey(key.author, key.rkey), key])).values(),
	];

	if (unique.length === 0) return new Map();

	const table = database.tables.messages;

	const rows = await database.db
		.select()
		.from(table)
		.where(
			and(
				eq(table.space, space),
				or(...unique.map((key) => and(eq(table.author, key.author), eq(table.rkey, key.rkey)))),
			),
		);

	return new Map(rows.map((row) => [messageRefKey(row.author, row.rkey), row]));
};

export const fetchMoved = async (
	database: Database,
	moved: readonly MovedMessage[],
): Promise<MessageRow[]> => {
	if (moved.length === 0) return [];

	const bySpace = new Map<string, MovedMessage[]>();

	for (const entry of moved) {
		const held = bySpace.get(entry.source) ?? [];

		held.push(entry);
		bySpace.set(entry.source, held);
	}

	const out: MessageRow[] = [];

	for (const [source, entries] of bySpace) {
		const rows = await fetchMessagesByKey(database, source, entries);

		for (const entry of entries) {
			const row = rows.get(messageRefKey(entry.author, entry.rkey));

			if (row) out.push(row);
		}
	}

	return out;
};

const arrivedFrom = (moved: readonly MovedMessage[], fetched: readonly MessageRow[]): MovedIn => {
	const wanted = new Set(
		moved.map((entry) => movedPlacementKey(entry.source, entry.author, entry.rkey)),
	);

	const rows = fetched.filter((row) => wanted.has(placementRefKey(row)));
	const byKey = new Map(rows.map((row) => [placementRefKey(row), row]));

	const placements = movedPlacements(
		moved.flatMap((entry) => {
			const row = byKey.get(movedPlacementKey(entry.source, entry.author, entry.rkey));

			return row ? [{ ...entry, placement: row.placement }] : [];
		}),
	);

	return { rows, placements };
};

export const movedIn = async (
	database: Database,
	space: string,
	sources: readonly string[],
): Promise<MovedIn> => {
	const moved = await movedInto(database, space, sources);

	return arrivedFrom(moved, await fetchMoved(database, moved));
};

export const movedInMany = async (
	database: Database,
	spaces: readonly string[],
	sources: readonly string[],
): Promise<Map<string, MovedIn>> => {
	const byDestination = await movedIntoMany(database, spaces, sources);
	const fetched = await fetchMoved(database, [...byDestination.values()].flat());

	return new Map(
		spaces.map((space) => [space, arrivedFrom(byDestination.get(space) ?? [], fetched)]),
	);
};

export const placementOf = async (
	database: Database,
	space: string,
	key: string,
	sources: readonly string[],
): Promise<string> => {
	const table = database.tables.messages;

	const [native, gone, arrived] = await Promise.all([
		database.db
			.select({ author: table.author, placement: table.placement })
			.from(table)
			.where(and(eq(table.space, space), eq(table.rkey, key))),
		movedOutOf(database, space, sources),
		movedIn(database, space, sources),
	]);

	const here = native.find((row) => !gone.has(messageRefKey(row.author, key)));

	if (here) return here.placement;

	const moved = arrived.rows.find((row) => row.rkey === key);

	return moved ? (arrived.placements.get(placementRefKey(moved)) ?? moved.placement) : key;
};
