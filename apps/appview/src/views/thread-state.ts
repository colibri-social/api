import type { ChannelState } from "@colibri-social/community";
import { and, count, eq, inArray } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import { newestAuthors } from "./newest-messages.js";

const PARTICIPANT_LIMIT = 5;
const PARTICIPANT_SCAN = 200;

export const messageCounts = async (
	ctx: BaseContext,
	spaces: string[],
): Promise<Map<string, number>> => {
	if (spaces.length === 0) return new Map();

	const table = ctx.database.tables.messages;

	const rows = await ctx.database.db
		.select({ space: table.space, total: count() })
		.from(table)
		.where(inArray(table.space, spaces))
		.groupBy(table.space);

	return new Map(rows.map((row) => [row.space, row.total]));
};

export const recentParticipants = async (
	ctx: BaseContext,
	spaces: string[],
): Promise<Map<string, string[]>> => {
	const participants = new Map<string, string[]>(spaces.map((space) => [space, []]));

	for (const row of await newestAuthors(ctx.database, spaces, PARTICIPANT_SCAN)) {
		const seen = participants.get(row.space);

		if (!seen || seen.length === PARTICIPANT_LIMIT || seen.includes(row.author)) continue;

		seen.push(row.author);
	}

	return participants;
};

export const viewerMutes = async (
	ctx: BaseContext,
	spaces: string[],
	viewer: string,
): Promise<Set<string>> => {
	if (spaces.length === 0) return new Set();

	const table = ctx.database.tables.mutes;

	const rows = await ctx.database.db
		.select({ subject: table.subject })
		.from(table)
		.where(and(eq(table.did, viewer), inArray(table.subject, spaces)));

	return new Set(rows.map((row) => row.subject));
};

export const viewerCursors = async (
	ctx: BaseContext,
	community: string,
	skeys: string[],
	viewer: string,
): Promise<Map<string, string>> => {
	if (skeys.length === 0) return new Map();

	const table = ctx.database.tables.readCursors;

	const rows = await ctx.database.db
		.select({ channel: table.channel, cursor: table.cursor })
		.from(table)
		.where(
			and(eq(table.did, viewer), eq(table.community, community), inArray(table.channel, skeys)),
		);

	return new Map(rows.map((row) => [row.channel, row.cursor]));
};

export const channelStates = async (
	ctx: BaseContext,
	spaces: string[],
): Promise<Map<string, ChannelState>> => {
	const states = new Map<string, ChannelState>();

	for (const space of new Set(spaces)) {
		const state = await ctx.loader.channel(space);

		if (state) states.set(space, state);
	}

	return states;
};
