import type { Queryable, Schema } from "@colibri-social/appview-db";
import { COLLECTIONS, LABEL_VALUES } from "@colibri-social/lexicons";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { MovedCache } from "./moved-cache.js";

export type SuppressionDeps = {
	db: Queryable;
	tables: Schema;
	movedCache?: MovedCache;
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
