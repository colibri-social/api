import type { Queryable, Schema } from "@colibri-social/appview-db";
import { COLLECTIONS, LABEL_VALUES } from "@colibri-social/lexicons";
import { and, asc, eq, inArray } from "drizzle-orm";

export type SuppressionDeps = {
	db: Queryable;
	tables: Schema;
};

export type MessageRef = {
	author: string;
	rkey: string;
};

export type CurrentLabel = {
	src: string;
	val: string;
	scope: string[] | null;
	reason: string | null;
	createdAt: string;
};

export const messageRefKey = (author: string, rkey: string): string => {
	return `${author} ${rkey}`;
};

export const honoredLabelers = async (
	deps: SuppressionDeps,
	community: string,
): Promise<string[]> => {
	const [row] = await deps.db
		.select({ labelers: deps.tables.communities.labelers })
		.from(deps.tables.communities)
		.where(eq(deps.tables.communities.did, community))
		.limit(1);

	return [...new Set([...(row?.labelers ?? []), community])];
};

export type SpaceSubjects = {
	space: string;
	subjects: readonly MessageRef[];
};

export const messageLabelsMany = async (
	deps: SuppressionDeps,
	groups: readonly SpaceSubjects[],
	sources: readonly string[],
): Promise<Map<string, Map<string, CurrentLabel[]>>> => {
	const bySpace = new Map<string, Map<string, CurrentLabel[]>>(
		groups.map((group) => [group.space, new Map<string, CurrentLabel[]>()]),
	);

	const subjects = groups.flatMap((group) => group.subjects);

	if (subjects.length === 0 || sources.length === 0) return bySpace;

	const dids = [...new Set(subjects.map((subject) => subject.author))];
	const rkeys = [...new Set(subjects.map((subject) => subject.rkey))];
	const table = deps.tables.labels;

	const rows = await deps.db
		.select()
		.from(table)
		.where(
			and(
				inArray(
					table.space,
					groups.map((group) => group.space),
				),
				eq(table.subjectCollection, COLLECTIONS.message),
				inArray(table.subjectDid, dids),
				inArray(table.subjectRkey, rkeys),
				inArray(table.src, [...sources]),
			),
		)
		.orderBy(asc(table.rkey));

	const wanted = new Map(
		groups.map((group) => [
			group.space,
			new Set(group.subjects.map((subject) => messageRefKey(subject.author, subject.rkey))),
		]),
	);

	const latest = new Map<string, { space: string; subject: string; row: (typeof rows)[number] }>();

	for (const row of rows) {
		const subject = messageRefKey(row.subjectDid, row.subjectRkey);

		if (!wanted.get(row.space)?.has(subject)) continue;

		latest.set(`${row.space} ${subject} ${row.src} ${row.val}`, { space: row.space, subject, row });
	}

	for (const { space, subject, row } of latest.values()) {
		if (row.negated) continue;

		const bySubject = bySpace.get(space);

		if (!bySubject) continue;

		const list = bySubject.get(subject) ?? [];

		list.push({
			src: row.src,
			val: row.val,
			scope: row.scope ?? null,
			reason: row.reason ?? null,
			createdAt: row.createdAt,
		});

		bySubject.set(subject, list);
	}

	return bySpace;
};

export const messageLabels = async (
	deps: SuppressionDeps,
	space: string,
	sources: readonly string[],
	subjects: readonly MessageRef[],
): Promise<Map<string, CurrentLabel[]>> => {
	return (await messageLabelsMany(deps, [{ space, subjects }], sources)).get(space) ?? new Map();
};

export const hiddenFrom = (labels: Map<string, CurrentLabel[]>): Set<string> => {
	const hidden = new Set<string>();

	for (const [subject, list] of labels) {
		if (list.some((label) => label.val === LABEL_VALUES.hidden)) hidden.add(subject);
	}

	return hidden;
};

export const hiddenMessageKeys = async (
	deps: SuppressionDeps,
	space: string,
	sources: readonly string[],
	subjects: readonly MessageRef[],
): Promise<Set<string>> => {
	return hiddenFrom(await messageLabels(deps, space, sources, subjects));
};

export const isMessageHidden = async (
	deps: SuppressionDeps,
	space: string,
	community: string,
	subject: MessageRef,
): Promise<boolean> => {
	const sources = await honoredLabelers(deps, community);
	const hidden = await hiddenMessageKeys(deps, space, sources, [subject]);

	return hidden.has(messageRefKey(subject.author, subject.rkey));
};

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

export const movedDestinationsMany = async (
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

export const movedIntoMany = async (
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
