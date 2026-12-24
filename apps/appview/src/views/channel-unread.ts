import type { Schema } from "@colibri-social/appview-db";
import { canRead, toChannelState } from "@colibri-social/community";
import { mapWithConcurrency } from "@colibri-social/identity";
import { asSpaceRef, asTid } from "@colibri-social/lexicons";
import {
	hiddenFrom,
	type MessageRef,
	messageLabels,
	messageRefKey,
	movedOutOf,
} from "@colibri-social/projections";
import { and, asc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import { labelReads } from "../label-reads.js";
import type { UnreadStatus } from "./channel.js";
import { groupBySpace, movedIn, placementRefKey } from "./channel-moves.js";
import { labelSources } from "./channel-policy.js";
import { type UnreadCandidate, unreadCandidates, unreadChecks } from "./unread-candidates.js";

type ChannelRow = Schema["channels"]["$inferSelect"];

const UNREAD_PEEK = 5;
const UNREAD_SCAN_BATCH = 100;
const UNREAD_SCAN_BATCHES_MAX = 10;
export const CHANNEL_CHECK_CONCURRENCY = 8;

const cursorKey = (community: string, skey: string): string => {
	return `${community} ${skey}`;
};

const hasUnreadMovedIn = async (
	ctx: BaseContext,
	space: string,
	did: string,
	sources: readonly string[],
	cursor: string | undefined,
): Promise<boolean> => {
	const arrived = await movedIn(labelReads(ctx), space, sources);

	const fresh = arrived.rows.filter((row) => {
		const placement = arrived.placements.get(placementRefKey(row)) ?? row.placement;

		return row.author !== did && (cursor === undefined || placement > cursor);
	});

	for (const [source, group] of groupBySpace(fresh)) {
		const hidden = hiddenFrom(await messageLabels(ctx.database, source, sources, group));

		if (group.some((row) => !hidden.has(messageRefKey(row.author, row.rkey)))) return true;
	}

	return false;
};

export const hasUnreadMessages = async (
	ctx: BaseContext,
	space: string,
	did: string,
	sources: readonly string[],
	cursor?: string,
	candidate?: UnreadCandidate,
): Promise<boolean> => {
	if (candidate?.movedIn !== false && (await hasUnreadMovedIn(ctx, space, did, sources, cursor))) {
		return true;
	}

	if (candidate?.messages === false) return false;

	const table = ctx.database.tables.messages;
	const gone = await movedOutOf(labelReads(ctx), space, sources);

	const messagesAfter = (after: string | undefined, limit: number) => {
		return ctx.database.db
			.select({ author: table.author, rkey: table.rkey, placement: table.placement })
			.from(table)
			.where(
				after
					? and(eq(table.space, space), ne(table.author, did), gt(table.placement, after))
					: and(eq(table.space, space), ne(table.author, did)),
			)
			.orderBy(asc(table.placement))
			.limit(limit);
	};

	const anyVisible = async (rows: readonly MessageRef[]): Promise<boolean> => {
		const hidden = hiddenFrom(await messageLabels(ctx.database, space, sources, rows));

		return rows.some((row) => {
			const key = messageRefKey(row.author, row.rkey);

			return !hidden.has(key) && !gone.has(key);
		});
	};

	const first = await messagesAfter(cursor, UNREAD_PEEK);

	if (await anyVisible(first)) return true;
	if (first.length < UNREAD_PEEK) return false;

	let after = cursor;

	for (let batch = 0; batch < UNREAD_SCAN_BATCHES_MAX; batch += 1) {
		const rows = await messagesAfter(after, UNREAD_SCAN_BATCH);

		if (await anyVisible(rows)) return true;
		if (rows.length < UNREAD_SCAN_BATCH) return false;

		after = rows.at(-1)?.placement;
	}

	return false;
};

export const countUnreadMentions = async (
	ctx: BaseContext,
	space: string,
	did: string,
	sources: readonly string[],
	cursor?: string,
): Promise<number> => {
	const table = ctx.database.tables.notifications;

	const rows = await ctx.database.db
		.select({ messageAuthor: table.messageAuthor, messageRkey: table.messageRkey })
		.from(table)
		.where(
			cursor
				? and(
						eq(table.space, space),
						eq(table.recipient, did),
						inArray(table.kind, ["mention", "reply"]),
						gt(sql`coalesce(${table.messagePlacement}, ${table.messageRkey})`, cursor),
					)
				: and(
						eq(table.space, space),
						eq(table.recipient, did),
						inArray(table.kind, ["mention", "reply"]),
					),
		);

	if (rows.length === 0) return 0;

	const messages = ctx.database.tables.messages;

	const surviving = await ctx.database.db
		.select({ author: messages.author, rkey: messages.rkey })
		.from(messages)
		.where(
			and(
				inArray(messages.author, [...new Set(rows.map((row) => row.messageAuthor))]),
				inArray(messages.rkey, [...new Set(rows.map((row) => row.messageRkey))]),
			),
		);

	const present = new Set(surviving.map((row) => messageRefKey(row.author, row.rkey)));

	const subjects = rows
		.map((row) => ({ author: row.messageAuthor, rkey: row.messageRkey }))
		.filter((subject) => present.has(messageRefKey(subject.author, subject.rkey)));

	if (subjects.length === 0) return 0;

	const hidden = hiddenFrom(await messageLabels(ctx.database, space, sources, subjects));

	return subjects.filter((subject) => !hidden.has(messageRefKey(subject.author, subject.rkey)))
		.length;
};

const memberCommunities = async (ctx: BaseContext, did: string): Promise<string[]> => {
	const table = ctx.database.tables.members;

	const rows = await ctx.database.db
		.select({ community: table.community })
		.from(table)
		.where(eq(table.did, did));

	return [...new Set(rows.map((row) => row.community))];
};

const readableChannels = async (
	ctx: BaseContext,
	did: string,
	communityDids: string[],
): Promise<ChannelRow[]> => {
	const table = ctx.database.tables.channels;

	const channelRows = await ctx.database.db
		.select()
		.from(table)
		.where(inArray(table.community, communityDids));

	const present = [...new Set(channelRows.map((row) => row.community))];

	const access = new Map(
		await Promise.all(
			present.map(async (community) => {
				const [authz, audiences] = await Promise.all([
					ctx.loader.authz(community, did),
					ctx.loader.categoryScopes(community),
				]);

				return [community, { authz, audiences }] as const;
			}),
		),
	);

	return channelRows.filter((row) => {
		const entry = access.get(row.community);

		if (!entry) return false;

		const category = row.category ? entry.audiences.get(row.category) : null;

		return canRead(entry.authz, toChannelState(row, category));
	});
};

export const unreadStatus = async (
	ctx: BaseContext,
	did: string,
	options: { community?: string; limit?: number } = {},
): Promise<UnreadStatus[]> => {
	const limit = options.limit ?? 50;

	const communityDids = options.community ? [options.community] : await memberCommunities(ctx, did);

	if (communityDids.length === 0) return [];

	const readable = await readableChannels(ctx, did, communityDids);

	if (readable.length === 0) return [];

	const cursorTable = ctx.database.tables.readCursors;

	const cursorRows = await ctx.database.db
		.select()
		.from(cursorTable)
		.where(
			and(
				eq(cursorTable.did, did),
				inArray(cursorTable.community, communityDids),
				inArray(
					cursorTable.channel,
					readable.map((row) => row.skey),
				),
			),
		);

	const cursorByChannel = new Map(
		cursorRows.map((row) => [cursorKey(row.community, row.channel), row.cursor]),
	);

	const sourcesByCommunity = new Map(
		await Promise.all(
			communityDids.map(async (community) => {
				return [community, await labelSources(ctx, community)] as const;
			}),
		),
	);

	const listed = options.community ? readable : readable.slice(0, limit);
	const allSources = [...new Set([...sourcesByCommunity.values()].flat())];
	const candidates = await unreadCandidates(ctx, did, listed, allSources);

	return mapWithConcurrency(listed, CHANNEL_CHECK_CONCURRENCY, async (row) => {
		const cursor = cursorByChannel.get(cursorKey(row.community, row.skey));
		const sources = sourcesByCommunity.get(row.community) ?? [row.community];
		const candidate = candidates.get(row.space);
		const checks = unreadChecks(candidate);

		const [hasUnread, unreadMentions] = await Promise.all([
			checks.messages ? hasUnreadMessages(ctx, row.space, did, sources, cursor, candidate) : false,
			checks.mentions ? countUnreadMentions(ctx, row.space, did, sources, cursor) : 0,
		]);

		return {
			channel: asSpaceRef(row.space),
			hasUnread,
			unreadMentions,
			cursor: cursor ? asTid(cursor) : undefined,
		} as UnreadStatus;
	});
};
