import { anyOf } from "@colibri-social/appview-db";
import type { ActorAuthz } from "@colibri-social/community";
import { asUri } from "@colibri-social/lexicons";
import { hiddenFrom, messageLabels, messageRefKey, movedInto } from "@colibri-social/projections";
import { and, eq, exists, inArray, type SQL, sql } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import { labelReads } from "../label-reads.js";
import type { ActorViews } from "./actor.js";
import type { ChannelSummary, ChannelViews } from "./channel.js";
import { readPolicy } from "./channel-policy.js";
import { loadMovedAround, newestVisible } from "./newest-visible.js";
import type { ThreadRow } from "./thread.js";
import type { ThreadFacts } from "./thread-facts.js";
import { messageCounts, recentParticipants } from "./thread-state.js";
import { forEachValue } from "./wanted-values.js";

type ViewerRow = {
	viewer: string;
	cursor: string | null;
	muted: boolean;
	recorded: boolean;
	pinged: boolean;
	left: boolean;
	mentions: number;
};

type Batch = {
	viewers: Set<string>;
	rows: Promise<Map<string, ViewerRow>>;
};

const VIEWERS_PER_QUERY = 500;

const flag = (condition: SQL) => {
	return condition.mapWith((value: unknown) => value === true || Number(value) === 1);
};

export class ThreadAudience {
	private batch: Batch | null = null;
	private loadedSpace: ReturnType<ThreadAudience["loadSpace"]> | undefined;
	private readonly summaries = new Map<string, Promise<ChannelSummary | undefined>>();

	constructor(
		private readonly ctx: BaseContext,
		private readonly channels: ChannelViews,
		private readonly actors: ActorViews,
		private readonly row: ThreadRow,
	) {}

	async facts(viewer: string, authz: ActorAuthz): Promise<ThreadFacts> {
		const [space, row, lastMessage] = await Promise.all([
			this.space(),
			this.viewerRow(viewer),
			this.lastMessage(viewer, authz),
		]);

		const newest = viewer === space.newest?.author ? space.newestByOthers : space.newest;
		const implied = (row.pinged || space.movedAuthors.has(viewer)) && !row.left;

		return {
			messageCount: space.messageCount,
			movedInCount: space.movedInCount,
			participants: space.participants,
			lastMessage,
			following: row.recorded || implied,
			muted: row.muted,
			hasUnread: newest !== undefined && newest.placement > (row.cursor ?? ""),
			unreadMentions: row.mentions,
			cursor: row.cursor ?? undefined,
		};
	}

	private space() {
		this.loadedSpace ??= this.loadSpace();

		return this.loadedSpace;
	}

	private async loadSpace() {
		const { ctx } = this;
		const { space, community } = this.row;
		const sources = await this.channels.labelSources(community);

		const [counts, participants, moved, around] = await Promise.all([
			messageCounts(ctx, [space]),
			recentParticipants(ctx, [space]),
			movedInto(labelReads(ctx), space, sources),
			loadMovedAround(ctx, space, sources),
		]);

		const newest = await newestVisible(ctx, space, sources, around);
		const author = newest.message?.author;

		const byOthers = author ? await newestVisible(ctx, space, sources, around, author) : undefined;

		return {
			messageCount: (counts.get(space) ?? 0) + moved.length,
			movedInCount: moved.length,
			movedAuthors: new Set(moved.map((message) => message.author)),
			participants: participants.get(space) ?? [],
			newest: newest.message,
			newestByOthers: byOthers?.message,
			withheldFrom: newest.withheldFrom,
		};
	}

	private async lastMessage(
		viewer: string,
		authz: ActorAuthz,
	): Promise<ChannelSummary | undefined> {
		const audience = await this.summaryAudience(viewer, authz);

		const summary =
			this.summaries.get(audience) ??
			this.channels
				.latestSummaries([this.row.space], this.row.community, viewer, authz)
				.then((found) => found.get(this.row.space));

		this.summaries.set(audience, summary);

		const shared = await summary;
		const avatar = shared?.authorProfile?.avatar;

		if (!shared?.authorProfile || !avatar) return shared;

		return {
			...shared,
			authorProfile: {
				...shared.authorProfile,
				avatar: asUri(this.actors.signForViewer(avatar, viewer)),
			},
		};
	}

	private async summaryAudience(viewer: string, authz: ActorAuthz): Promise<string> {
		const { withheldFrom } = await this.space();

		if (withheldFrom.size === 0) return "everyone";

		const { seesHidden } = await readPolicy(this.ctx, this.row.space, viewer, authz);

		if (seesHidden) return "moderators";

		return withheldFrom.has(viewer) ? viewer : "everyone";
	}

	private async viewerRow(viewer: string): Promise<ViewerRow> {
		const batch = this.openBatch();

		batch.viewers.add(viewer);

		const row = (await batch.rows).get(viewer);

		if (!row) throw new Error(`no thread facts were loaded for ${viewer}`);

		return row;
	}

	private openBatch(): Batch {
		if (this.batch && this.batch.viewers.size < VIEWERS_PER_QUERY) return this.batch;

		const viewers = new Set<string>();

		const rows = new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
			if (this.batch?.viewers === viewers) this.batch = null;

			return this.loadViewers([...viewers]);
		});

		this.batch = { viewers, rows };

		return this.batch;
	}

	private async loadViewers(viewers: readonly string[]): Promise<Map<string, ViewerRow>> {
		const [states, mentions] = await Promise.all([
			this.viewerStates(viewers),
			this.unreadMentions(viewers),
		]);

		return new Map(
			states.map((state) => [
				state.viewer,
				{ ...state, mentions: mentions.get(state.viewer) ?? 0 },
			]),
		);
	}

	private viewerStates(viewers: readonly string[]) {
		const { space, community, skey } = this.row;
		const { db, tables } = this.ctx.database;
		const { leftThreads, messagePings, mutes, readCursors, threadFollows } = tables;
		const viewer = sql`wanted.value`;
		const one = { one: sql`1` };

		const mute = db
			.select(one)
			.from(mutes)
			.where(and(eq(mutes.did, viewer), eq(mutes.subject, space)));

		const follow = db
			.select(one)
			.from(threadFollows)
			.where(and(eq(threadFollows.space, space), eq(threadFollows.did, viewer)));

		const ping = db
			.select(one)
			.from(messagePings)
			.where(and(eq(messagePings.recipient, viewer), eq(messagePings.space, space)));

		const departure = db
			.select(one)
			.from(leftThreads)
			.where(and(eq(leftThreads.did, viewer), eq(leftThreads.space, space)));

		return db
			.select({
				viewer: sql<string>`${viewer}`,
				cursor: sql<string | null>`${readCursors.cursor}`,
				muted: flag(exists(mute)),
				recorded: flag(exists(follow)),
				pinged: flag(exists(ping)),
				left: flag(exists(departure)),
			})
			.from(forEachValue(this.ctx.database, viewers))
			.leftJoin(
				readCursors,
				and(
					eq(readCursors.did, viewer),
					eq(readCursors.community, community),
					eq(readCursors.channel, skey),
				),
			);
	}

	private async unreadMentions(viewers: readonly string[]): Promise<Map<string, number>> {
		const { space, community, skey } = this.row;
		const { db, tables } = this.ctx.database;
		const { messages, notifications, readCursors } = tables;
		const placement = sql`coalesce(${notifications.messagePlacement}, ${notifications.messageRkey})`;

		const rows = await db
			.select({
				recipient: notifications.recipient,
				author: notifications.messageAuthor,
				rkey: notifications.messageRkey,
			})
			.from(notifications)
			.leftJoin(
				readCursors,
				and(
					eq(readCursors.did, notifications.recipient),
					eq(readCursors.community, community),
					eq(readCursors.channel, skey),
				),
			)
			.where(
				and(
					eq(notifications.space, space),
					anyOf(notifications.recipient, viewers),
					inArray(notifications.kind, ["mention", "reply"]),
					sql`${placement} > coalesce(${readCursors.cursor}, '')`,
				),
			);

		const counts = new Map<string, number>();

		if (rows.length === 0) return counts;

		const surviving = await db
			.select({ author: messages.author, rkey: messages.rkey })
			.from(messages)
			.where(
				and(
					anyOf(messages.author, [...new Set(rows.map((row) => row.author))]),
					anyOf(messages.rkey, [...new Set(rows.map((row) => row.rkey))]),
				),
			);

		const sources = await this.channels.labelSources(community);
		const hidden = hiddenFrom(await messageLabels(this.ctx.database, space, sources, surviving));
		const present = new Set(surviving.map((row) => messageRefKey(row.author, row.rkey)));

		for (const row of rows) {
			const key = messageRefKey(row.author, row.rkey);

			if (!present.has(key) || hidden.has(key)) continue;

			counts.set(row.recipient, (counts.get(row.recipient) ?? 0) + 1);
		}

		return counts;
	}
}
