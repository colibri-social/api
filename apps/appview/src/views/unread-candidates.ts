import { COLLECTIONS, LABEL_VALUES } from "@colibri-social/lexicons";
import { and, type Column, eq, exists, gt, inArray, ne, type SQL, sql } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";

export type UnreadCandidate = {
	messages: boolean;
	mentions: boolean;
	movedIn: boolean;
};

const flag = (condition: SQL) => {
	return condition.mapWith((value: unknown) => value === true || Number(value) === 1);
};

type Place = { space: string; community: string; skey: string };

type PlaceColumns = {
	space: Column;
	community: Column;
	skey: Column;
};

const candidateQuery = (
	ctx: BaseContext,
	did: string,
	sources: readonly string[],
	place: PlaceColumns,
) => {
	const { db, tables } = ctx.database;
	const { readCursors, messages, notifications, labels } = tables;
	const cursor = readCursors.cursor;

	const after = (column: SQL) => {
		return gt(column, sql`coalesce(${cursor}, '')`);
	};

	const foreignMessage = db
		.select({ one: sql`1` })
		.from(messages)
		.where(
			and(
				eq(messages.space, place.space),
				ne(messages.author, did),
				after(sql`${messages.placement}`),
			),
		);

	const ping = db
		.select({ one: sql`1` })
		.from(notifications)
		.where(
			and(
				eq(notifications.space, place.space),
				eq(notifications.recipient, did),
				inArray(notifications.kind, ["mention", "reply"]),
				after(sql`coalesce(${notifications.messagePlacement}, ${notifications.messageRkey})`),
			),
		);

	const arrival = db
		.select({ one: sql`1` })
		.from(labels)
		.where(
			and(
				eq(labels.destination, place.space),
				eq(labels.val, LABEL_VALUES.moved),
				eq(labels.subjectCollection, COLLECTIONS.message),
				inArray(labels.src, [...sources]),
			),
		);

	return {
		fields: {
			space: sql<string>`${place.space}`,
			messages: flag(exists(foreignMessage)),
			mentions: flag(exists(ping)),
			movedIn: flag(exists(arrival)),
		},
		cursorJoin: and(
			eq(readCursors.did, did),
			eq(readCursors.community, place.community),
			eq(readCursors.channel, place.skey),
		),
	};
};

const toCandidates = (
	rows: ReadonlyArray<{ space: string } & UnreadCandidate>,
): Map<string, UnreadCandidate> => {
	return new Map(
		rows.map((row) => [
			row.space,
			{ messages: row.messages, mentions: row.mentions, movedIn: row.movedIn },
		]),
	);
};

export const unreadCandidates = async (
	ctx: BaseContext,
	did: string,
	channels: readonly Place[],
	sources: readonly string[],
): Promise<Map<string, UnreadCandidate>> => {
	const { db, tables } = ctx.database;
	const { fields, cursorJoin } = candidateQuery(ctx, did, sources, tables.channels);

	const rows = await db
		.select(fields)
		.from(tables.channels)
		.leftJoin(tables.readCursors, cursorJoin)
		.where(
			inArray(
				tables.channels.space,
				channels.map((row) => row.space),
			),
		);

	return toCandidates(rows);
};

export const threadUnreadCandidates = async (
	ctx: BaseContext,
	did: string,
	threads: readonly Place[],
	sources: readonly string[],
): Promise<Map<string, UnreadCandidate>> => {
	if (threads.length === 0) return new Map();

	const { db, tables } = ctx.database;
	const { fields, cursorJoin } = candidateQuery(ctx, did, sources, tables.threads);

	const rows = await db
		.select(fields)
		.from(tables.threads)
		.leftJoin(tables.readCursors, cursorJoin)
		.where(
			inArray(
				tables.threads.space,
				threads.map((row) => row.space),
			),
		);

	return toCandidates(rows);
};

export const unreadChecks = (candidate: UnreadCandidate | undefined) => {
	return {
		messages: candidate ? candidate.messages || candidate.movedIn : true,
		mentions: candidate ? candidate.mentions : true,
	};
};
