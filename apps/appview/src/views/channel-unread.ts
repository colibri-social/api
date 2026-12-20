import type { Schema } from "@colibri-social/appview-db";
import {
	type ActorAuthz,
	type CategoryScope,
	canRead,
	toChannelState,
} from "@colibri-social/community";
import { asSpaceRef, asTid } from "@colibri-social/lexicons";
import { hiddenFrom, messageLabels, messageRefKey, movedOutOf } from "@colibri-social/projections";
import { and, asc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { UnreadStatus } from "./channel.js";
import { groupBySpace, movedIn, placementRefKey } from "./channel-moves.js";
import { labelSources } from "./channel-policy.js";

type ChannelRow = Schema["channels"]["$inferSelect"];

const UNREAD_SCAN_BATCH = 100;

const cursorKey = (community: string, skey: string): string => {
	return `${community} ${skey}`;
};

const hasUnreadMovedIn = async (
	ctx: AppContext,
	space: string,
	did: string,
	sources: readonly string[],
	cursor: string | undefined,
): Promise<boolean> => {
	const arrived = await movedIn(ctx.database, space, sources);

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
	ctx: AppContext,
	space: string,
	did: string,
	sources: readonly string[],
	cursor?: string,
): Promise<boolean> => {
	if (await hasUnreadMovedIn(ctx, space, did, sources, cursor)) return true;

	const table = ctx.database.tables.messages;
	const gone = await movedOutOf(ctx.database, space, sources);
	let after = cursor;

	for (;;) {
		const rows = await ctx.database.db
			.select({ author: table.author, rkey: table.rkey, placement: table.placement })
			.from(table)
			.where(
				after
					? and(eq(table.space, space), ne(table.author, did), gt(table.placement, after))
					: and(eq(table.space, space), ne(table.author, did)),
			)
			.orderBy(asc(table.placement))
			.limit(UNREAD_SCAN_BATCH);

		if (rows.length === 0) return false;

		const hidden = hiddenFrom(await messageLabels(ctx.database, space, sources, rows));

		const unread = rows.some((row) => {
			const key = messageRefKey(row.author, row.rkey);

			return !hidden.has(key) && !gone.has(key);
		});

		if (unread) return true;
		if (rows.length < UNREAD_SCAN_BATCH) return false;

		after = rows.at(-1)?.placement;
	}
};

export const countUnreadMentions = async (
	ctx: AppContext,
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

const memberCommunities = async (ctx: AppContext, did: string): Promise<string[]> => {
	const table = ctx.database.tables.members;

	const rows = await ctx.database.db
		.select({ community: table.community })
		.from(table)
		.where(eq(table.did, did));

	return [...new Set(rows.map((row) => row.community))];
};

const readableChannels = async (
	ctx: AppContext,
	did: string,
	communityDids: string[],
): Promise<ChannelRow[]> => {
	const table = ctx.database.tables.channels;

	const channelRows = await ctx.database.db
		.select()
		.from(table)
		.where(inArray(table.community, communityDids));

	const authzByCommunity = new Map<string, ActorAuthz>();
	const audiencesByCommunity = new Map<string, Map<string, CategoryScope>>();
	const readable: ChannelRow[] = [];

	for (const row of channelRows) {
		let authz = authzByCommunity.get(row.community);

		if (!authz) {
			authz = await ctx.loader.authz(row.community, did);
			authzByCommunity.set(row.community, authz);
		}

		let audiences = audiencesByCommunity.get(row.community);

		if (!audiences) {
			audiences = await ctx.loader.categoryScopes(row.community);
			audiencesByCommunity.set(row.community, audiences);
		}

		const category = row.category ? audiences.get(row.category) : null;

		if (canRead(authz, toChannelState(row, category))) readable.push(row);
	}

	return readable;
};

export const unreadStatus = async (
	ctx: AppContext,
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

	const sourcesByCommunity = new Map<string, string[]>();

	for (const community of communityDids) {
		sourcesByCommunity.set(community, await labelSources(ctx, community));
	}

	const statuses: UnreadStatus[] = [];

	for (const row of readable.slice(0, limit)) {
		const cursor = cursorByChannel.get(cursorKey(row.community, row.skey));
		const sources = sourcesByCommunity.get(row.community) ?? [row.community];

		const [hasUnread, unreadMentions] = await Promise.all([
			hasUnreadMessages(ctx, row.space, did, sources, cursor),
			countUnreadMentions(ctx, row.space, did, sources, cursor),
		]);

		statuses.push({
			channel: asSpaceRef(row.space),
			hasUnread,
			unreadMentions,
			cursor: cursor ? asTid(cursor) : undefined,
		} as UnreadStatus);
	}

	return statuses;
};
