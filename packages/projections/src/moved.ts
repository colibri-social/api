import type { Schema } from "@colibri-social/appview-db";
import { COLLECTIONS, LABEL_VALUES } from "@colibri-social/lexicons";
import { and, asc, eq, inArray } from "drizzle-orm";
import { messageRefKey, type SuppressionDeps } from "./hidden.js";
import { cachedPerSpace } from "./moved-cache.js";

export type MovedMessage = {
	source: string;
	author: string;
	rkey: string;
	batch: string;
	movedAt: string;
	reason: string | null;
};

type LabelRow = Schema["labels"]["$inferSelect"];

const latestPerSubject = (rows: readonly LabelRow[]): Map<string, LabelRow> => {
	const latest = new Map<string, LabelRow>();

	for (const row of rows) {
		latest.set(`${row.space} ${row.subjectDid} ${row.subjectRkey} ${row.src}`, row);
	}

	return latest;
};

const movedLabelsIn = async (
	deps: SuppressionDeps,
	spaces: readonly string[],
	sources: readonly string[],
): Promise<LabelRow[]> => {
	const table = deps.tables.labels;

	return deps.db
		.select()
		.from(table)
		.where(
			and(
				inArray(table.space, [...spaces]),
				eq(table.val, LABEL_VALUES.moved),
				eq(table.subjectCollection, COLLECTIONS.message),
				inArray(table.src, [...sources]),
			),
		)
		.orderBy(asc(table.rkey));
};

const loadMovedDestinations = async (
	deps: SuppressionDeps,
	spaces: readonly string[],
	sources: readonly string[],
): Promise<Map<string, Map<string, string>>> => {
	const bySpace = new Map<string, Map<string, string>>(
		spaces.map((space) => [space, new Map<string, string>()]),
	);

	if (sources.length === 0 || spaces.length === 0) return bySpace;

	for (const row of latestPerSubject(await movedLabelsIn(deps, spaces, sources)).values()) {
		if (row.negated || !row.destination) continue;

		bySpace.get(row.space)?.set(messageRefKey(row.subjectDid, row.subjectRkey), row.destination);
	}

	return bySpace;
};

export const movedDestinationsMany = (
	deps: SuppressionDeps,
	spaces: readonly string[],
	sources: readonly string[],
): Promise<Map<string, Map<string, string>>> => {
	return cachedPerSpace({
		cache: deps.movedCache,
		kind: "out",
		spaces,
		sources,
		load: (missing) => loadMovedDestinations(deps, missing, sources),
		empty: () => new Map<string, string>(),
	});
};

export const movedDestinations = async (
	deps: SuppressionDeps,
	space: string,
	sources: readonly string[],
): Promise<Map<string, string>> => {
	return (await movedDestinationsMany(deps, [space], sources)).get(space) ?? new Map();
};

export const movedOutOfMany = async (
	deps: SuppressionDeps,
	spaces: readonly string[],
	sources: readonly string[],
): Promise<Map<string, Set<string>>> => {
	const destinations = await movedDestinationsMany(deps, spaces, sources);

	return new Map([...destinations].map(([space, moved]) => [space, new Set(moved.keys())]));
};

export const movedOutOf = async (
	deps: SuppressionDeps,
	space: string,
	sources: readonly string[],
): Promise<Set<string>> => {
	return new Set((await movedDestinations(deps, space, sources)).keys());
};

const loadMovedInto = async (
	deps: SuppressionDeps,
	destinations: readonly string[],
	sources: readonly string[],
): Promise<Map<string, MovedMessage[]>> => {
	const byDestination = new Map<string, MovedMessage[]>();

	if (sources.length === 0 || destinations.length === 0) return byDestination;

	const table = deps.tables.labels;

	const candidates = await deps.db
		.select({ space: table.space })
		.from(table)
		.where(
			and(
				inArray(table.destination, [...destinations]),
				eq(table.val, LABEL_VALUES.moved),
				eq(table.subjectCollection, COLLECTIONS.message),
				inArray(table.src, [...sources]),
			),
		);

	const spaces = [...new Set(candidates.map((row) => row.space))];

	if (spaces.length === 0) return byDestination;

	const rows = await deps.db
		.select()
		.from(table)
		.where(
			and(
				inArray(table.space, spaces),
				eq(table.val, LABEL_VALUES.moved),
				eq(table.subjectCollection, COLLECTIONS.message),
				inArray(table.src, [...sources]),
			),
		)
		.orderBy(asc(table.rkey));

	const wanted = new Set(destinations);

	for (const row of latestPerSubject(rows).values()) {
		if (row.negated || !row.destination || !wanted.has(row.destination) || !row.batch) continue;

		const list = byDestination.get(row.destination) ?? [];

		list.push({
			source: row.space,
			author: row.subjectDid,
			rkey: row.subjectRkey,
			batch: row.batch,
			movedAt: row.createdAt,
			reason: row.reason,
		});

		byDestination.set(row.destination, list);
	}

	return byDestination;
};

export const movedIntoMany = (
	deps: SuppressionDeps,
	destinations: readonly string[],
	sources: readonly string[],
): Promise<Map<string, MovedMessage[]>> => {
	return cachedPerSpace({
		cache: deps.movedCache,
		kind: "in",
		spaces: destinations,
		sources,
		load: (missing) => loadMovedInto(deps, missing, sources),
		empty: (): MovedMessage[] => [],
	});
};

export const movedInto = async (
	deps: SuppressionDeps,
	destination: string,
	sources: readonly string[],
): Promise<MovedMessage[]> => {
	return (await movedIntoMany(deps, [destination], sources)).get(destination) ?? [];
};

export const movedAuthorDestinations = async (
	deps: SuppressionDeps,
	author: string,
	sources: readonly string[],
	destinations?: readonly string[],
): Promise<Set<string>> => {
	const followed = new Set<string>();

	if (sources.length === 0 || destinations?.length === 0) return followed;

	const table = deps.tables.labels;

	const candidateFilters = [
		eq(table.subjectDid, author),
		eq(table.val, LABEL_VALUES.moved),
		eq(table.subjectCollection, COLLECTIONS.message),
		inArray(table.src, [...sources]),
	];

	if (destinations) candidateFilters.push(inArray(table.destination, [...destinations]));

	const candidates = await deps.db
		.select({ space: table.space, rkey: table.subjectRkey })
		.from(table)
		.where(and(...candidateFilters));

	if (candidates.length === 0) return followed;

	const rows = await deps.db
		.select()
		.from(table)
		.where(
			and(
				inArray(table.space, [...new Set(candidates.map((row) => row.space))]),
				eq(table.subjectDid, author),
				inArray(table.subjectRkey, [...new Set(candidates.map((row) => row.rkey))]),
				eq(table.val, LABEL_VALUES.moved),
				eq(table.subjectCollection, COLLECTIONS.message),
				inArray(table.src, [...sources]),
			),
		)
		.orderBy(asc(table.rkey));

	const wanted = destinations ? new Set(destinations) : null;

	for (const row of latestPerSubject(rows).values()) {
		if (row.negated || !row.destination) continue;
		if (wanted && !wanted.has(row.destination)) continue;

		followed.add(row.destination);
	}

	return followed;
};
