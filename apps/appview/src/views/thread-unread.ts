import { canReadThread } from "@colibri-social/community";
import { mapWithConcurrency } from "@colibri-social/identity";
import { asSpaceRef, asTid } from "@colibri-social/lexicons";
import { and, desc, eq, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import type { UnreadStatus } from "./channel.js";
import { labelSources } from "./channel-policy.js";
import {
	CHANNEL_CHECK_CONCURRENCY,
	countUnreadMentions,
	hasUnreadMessages,
} from "./channel-unread.js";
import { type ThreadRow, toThreadState } from "./thread.js";
import { followedThreads } from "./thread-follows.js";
import { channelStates, viewerCursors } from "./thread-state.js";
import { threadUnreadCandidates, unreadChecks } from "./unread-candidates.js";

const JOINED_THREADS_MAX = 100;

const openJoinedThreads = async (
	ctx: BaseContext,
	did: string,
	community: string,
	sources: readonly string[],
): Promise<ThreadRow[]> => {
	const { db, tables } = ctx.database;
	const { leftThreads, threads } = tables;
	const followed = await followedThreads(ctx, did, sources);

	const departure = db
		.select({ one: sql`1` })
		.from(leftThreads)
		.where(and(eq(leftThreads.did, did), eq(leftThreads.space, threads.space)));

	return db
		.select()
		.from(threads)
		.where(
			and(
				eq(threads.community, community),
				isNull(threads.closedAt),
				or(
					inArray(threads.space, [...followed]),
					and(eq(threads.anchorAuthor, did), notExists(departure)),
				),
			),
		)
		.orderBy(desc(threads.lastActivityAt))
		.limit(JOINED_THREADS_MAX);
};

const readableThreads = async (
	ctx: BaseContext,
	did: string,
	community: string,
	rows: readonly ThreadRow[],
): Promise<ThreadRow[]> => {
	const [authz, channels] = await Promise.all([
		ctx.loader.authz(community, did),
		channelStates(
			ctx,
			rows.map((row) => row.channel),
		),
	]);

	return rows.filter((row) => {
		const channel = channels.get(row.channel);

		return !!channel && canReadThread(authz, channel, toThreadState(row));
	});
};

export const unreadThreadStatus = async (
	ctx: BaseContext,
	did: string,
	community: string,
): Promise<UnreadStatus[]> => {
	const sources = await labelSources(ctx, community);
	const joined = await openJoinedThreads(ctx, did, community, sources);

	if (joined.length === 0) return [];

	const readable = await readableThreads(ctx, did, community, joined);
	const candidates = await threadUnreadCandidates(ctx, did, readable, sources);

	const waiting = readable.filter((row) => {
		const checks = unreadChecks(candidates.get(row.space));

		return checks.messages || checks.mentions;
	});

	const cursors = await viewerCursors(
		ctx,
		community,
		waiting.map((row) => row.skey),
		did,
	);

	const statuses = await mapWithConcurrency(waiting, CHANNEL_CHECK_CONCURRENCY, async (row) => {
		const cursor = cursors.get(row.skey);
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

	return statuses.filter((status) => status.hasUnread || status.unreadMentions > 0);
};
