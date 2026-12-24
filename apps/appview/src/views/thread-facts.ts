import type { ActorAuthz } from "@colibri-social/community";
import { mapWithConcurrency } from "@colibri-social/identity";
import { movedIntoMany } from "@colibri-social/projections";
import type { BaseContext } from "../context-base.js";
import { labelReads } from "../label-reads.js";
import type { ChannelSummary, ChannelViews } from "./channel.js";
import { CHANNEL_CHECK_CONCURRENCY } from "./channel-unread.js";
import type { ThreadRow } from "./thread.js";
import { followedThreads } from "./thread-follows.js";
import { messageCounts, recentParticipants, viewerCursors, viewerMutes } from "./thread-state.js";
import { threadUnreadCandidates, unreadChecks } from "./unread-candidates.js";

export type ThreadFacts = {
	messageCount: number;
	movedInCount: number;
	participants: readonly string[];
	lastMessage: ChannelSummary | undefined;
	following: boolean;
	muted: boolean;
	hasUnread: boolean;
	unreadMentions: number;
	cursor: string | undefined;
};

export const threadFacts = async (
	ctx: BaseContext,
	channels: ChannelViews,
	rows: readonly ThreadRow[],
	authz: ActorAuthz,
	viewer: string,
): Promise<Map<string, ThreadFacts>> => {
	const spaces = rows.map((row) => row.space);
	const sources = await channels.labelSources(authz.community);

	const [counts, followed, muted, cursors, lastMessages, candidates, movedInBySpace, participants] =
		await Promise.all([
			messageCounts(ctx, spaces),
			followedThreads(ctx, viewer, sources, spaces),
			viewerMutes(ctx, spaces, viewer),
			viewerCursors(
				ctx,
				authz.community,
				rows.map((row) => row.skey),
				viewer,
			),
			channels.latestSummaries(spaces, authz.community, viewer, authz),
			threadUnreadCandidates(ctx, viewer, rows, sources),
			movedIntoMany(labelReads(ctx), spaces, sources),
			recentParticipants(ctx, spaces),
		]);

	const entries = await mapWithConcurrency(rows, CHANNEL_CHECK_CONCURRENCY, async (row) => {
		const cursor = cursors.get(row.skey);
		const movedIn = movedInBySpace.get(row.space) ?? [];
		const checks = unreadChecks(candidates.get(row.space));

		const [hasUnread, unreadMentions] = await Promise.all([
			checks.messages ? channels.hasUnreadMessages(row.space, viewer, sources, cursor) : false,
			checks.mentions ? channels.countUnreadMentions(row.space, viewer, sources, cursor) : 0,
		]);

		const facts: ThreadFacts = {
			messageCount: (counts.get(row.space) ?? 0) + movedIn.length,
			movedInCount: movedIn.length,
			participants: participants.get(row.space) ?? [],
			lastMessage: lastMessages.get(row.space),
			following: followed.has(row.space),
			muted: muted.has(row.space),
			hasUnread,
			unreadMentions,
			cursor,
		};

		return [row.space, facts] as const;
	});

	return new Map(entries);
};
