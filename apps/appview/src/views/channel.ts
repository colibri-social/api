import type { Schema } from "@colibri-social/appview-db";
import type { ActorAuthz } from "@colibri-social/community";
import { asTid, type social } from "@colibri-social/lexicons";
import { messageRefKey, movedOutOf } from "@colibri-social/projections";
import { parseSpaceRef } from "@colibri-social/space";
import { and, asc, desc, eq, gt, gte, lt, lte } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import { labelReads } from "../label-reads.js";
import type { ActorViews } from "./actor.js";
import { signedForViewer } from "./channel-attachments.js";
import { hydrateMessages } from "./channel-hydrate.js";
import {
	byPlacementDesc,
	fetchMessagesByKey,
	groupBySpace,
	type MessageKey,
	type MessageRow,
	movedIn,
	type Placed,
	type PlacedMessageKey,
	placementOf,
	placementRefKey,
} from "./channel-moves.js";
import { type ChannelDeps, labelSources, readPolicy } from "./channel-policy.js";
import { reactionPage } from "./channel-reactions.js";
import { channelSummaries, latestSummaries } from "./channel-summaries.js";
import { countUnreadMentions, hasUnreadMessages, unreadStatus } from "./channel-unread.js";
import type { UnreadCandidate } from "./unread-candidates.js";

export type MessageView = social.colibri.beta.channel.defs.MessageView;
export type AttachmentView = social.colibri.beta.channel.defs.AttachmentView;
export type ReactionView = social.colibri.beta.channel.defs.ReactionView;
export type UnreadStatus = social.colibri.beta.channel.defs.UnreadStatus;
export type DeletedMessageView = social.colibri.beta.channel.defs.DeletedMessageView;
export type ChannelSummary = social.colibri.beta.channel.defs.ChannelSummary;

type CommunityRow = Schema["communities"]["$inferSelect"];

type MessagePage = { messages: MessageView[]; cursor?: string; forwardCursor?: string };

type PageOptions = { limit: number; cursor?: string; reverse?: boolean; inclusive?: boolean };

export type LatePreviewTarget = {
	space: string;
	readingSpace: string;
	author: string;
	rkey: string;
};

export type ReadPolicy = {
	community: CommunityRow | null;
	sources: string[];
	seesHidden: boolean;
};

export type HydrateOptions = {
	embedWaitMs?: number;
	onLatePreviews?: (target: LatePreviewTarget, unresolved: string[]) => void;
	onPage?: (keys: PlacedMessageKey[]) => void;
	policy?: ReadPolicy;
};

export class ChannelViews {
	private readonly deps: ChannelDeps;

	constructor(
		private readonly ctx: BaseContext,
		actors: ActorViews,
	) {
		this.deps = { ctx, actors };
	}

	forViewer(message: MessageView, viewer: string): MessageView {
		return signedForViewer(this.deps.actors, message, viewer);
	}

	async labelSources(community: string): Promise<string[]> {
		return labelSources(this.ctx, community);
	}

	async messages(
		space: string,
		viewer: string | null,
		options: {
			limit: number;
			cursor?: string;
			reverse?: boolean;
			around?: string;
			authz?: ActorAuthz;
		},
		hydration: HydrateOptions = {},
	): Promise<MessagePage> {
		const policy = hydration.policy ?? (await readPolicy(this.ctx, space, viewer, options.authz));

		const withPolicy = { ...hydration, policy };

		if (options.around !== undefined) {
			return this.messagesAround(space, viewer, options.around, options.limit, withPolicy);
		}

		return this.page(space, viewer, options, withPolicy);
	}

	private async sourcesFor(space: string, hydration: HydrateOptions): Promise<string[]> {
		return hydration.policy?.sources ?? (await this.labelSources(parseSpaceRef(space).authority));
	}

	private async messagesAround(
		space: string,
		viewer: string | null,
		around: string,
		limit: number,
		hydration: HydrateOptions,
	): Promise<MessagePage> {
		const sources = await this.sourcesFor(space, hydration);
		const placement = await placementOf(labelReads(this.ctx), space, around, sources);
		const newerLimit = Math.floor(limit / 2);

		const [older, newer] = await Promise.all([
			this.page(
				space,
				viewer,
				{ limit: limit - newerLimit, cursor: placement, inclusive: true },
				hydration,
			),
			this.page(
				space,
				viewer,
				{ limit: Math.max(newerLimit, 1), cursor: placement, reverse: true },
				hydration,
			),
		]);

		const newerMessages = newerLimit > 0 ? newer.messages : [];

		const forwardCursor =
			newerLimit > 0 ? newer.cursor : newer.messages.length > 0 ? placement : undefined;

		return {
			messages: [...[...newerMessages].reverse(), ...older.messages],
			...(older.cursor ? { cursor: older.cursor } : {}),
			...(forwardCursor ? { forwardCursor } : {}),
		};
	}

	private async page(
		space: string,
		viewer: string | null,
		options: PageOptions,
		hydration: HydrateOptions = {},
	): Promise<{ messages: MessageView[]; cursor?: string }> {
		const limit = options.limit;
		const reverse = options.reverse ?? false;
		const inclusive = options.inclusive ?? false;
		const sources = await this.sourcesFor(space, hydration);
		const table = this.ctx.database.tables.messages;
		const order = reverse ? asc(table.placement) : desc(table.placement);
		const from = options.cursor;
		const after = inclusive ? gte : gt;
		const before = inclusive ? lte : lt;

		const boundary = from
			? reverse
				? after(table.placement, from)
				: before(table.placement, from)
			: undefined;

		const [gone, arrived, native] = await Promise.all([
			movedOutOf(labelReads(this.ctx), space, sources),
			movedIn(labelReads(this.ctx), space, sources),
			this.ctx.database.db
				.select()
				.from(table)
				.where(boundary ? and(eq(table.space, space), boundary) : eq(table.space, space))
				.orderBy(order)
				.limit(limit + 1),
		]);

		const placed: Placed[] = native
			.filter((row) => !gone.has(messageRefKey(row.author, row.rkey)))
			.map((row) => ({ row, key: row.placement }));

		for (const row of arrived.rows) {
			placed.push({ row, key: arrived.placements.get(placementRefKey(row)) ?? row.placement });
		}

		const beyondCursor = (key: string): boolean => {
			if (from === undefined) return true;
			if (inclusive && key === from) return true;

			return reverse ? key > from : key < from;
		};

		const ordered = placed
			.filter((entry) => beyondCursor(entry.key))
			.sort((a, b) => (reverse ? byPlacementDesc(b, a) : byPlacementDesc(a, b)));

		const page = ordered.slice(0, limit);
		const more = ordered.length > limit || native.length > limit;
		const cursor = more ? (page.at(-1)?.key ?? native.at(-1)?.placement) : undefined;

		hydration.onPage?.(
			page.map(({ row }) => ({ space: row.space, author: row.author, rkey: row.rkey })),
		);

		const views = await this.hydrateAcrossSpaces(
			viewer,
			page.map((entry) => entry.row),
			space,
			hydration,
		);

		const messages: MessageView[] = [];

		for (const entry of page) {
			const view = views.get(placementRefKey(entry.row));

			if (view) messages.push({ ...view, placement: asTid(entry.key) });
		}

		return { messages, cursor };
	}

	async summaries(community: string, viewer: string, authz: ActorAuthz): Promise<ChannelSummary[]> {
		return channelSummaries(this.deps, community, viewer, authz);
	}

	async latestSummaries(
		spaces: readonly string[],
		community: string,
		viewer: string,
		authz: ActorAuthz,
	): Promise<Map<string, ChannelSummary>> {
		return latestSummaries(this.deps, spaces, community, viewer, authz);
	}

	private async hydrateAcrossSpaces(
		viewer: string | null,
		rows: MessageRow[],
		readingSpace: string,
		options: HydrateOptions = {},
	): Promise<Map<string, MessageView>> {
		const views = new Map<string, MessageView>();

		for (const [space, group] of groupBySpace(rows)) {
			const hydrated = await hydrateMessages(
				this.deps,
				space,
				viewer,
				group,
				readingSpace,
				options,
			);

			for (const view of hydrated) {
				views.set(`${space} ${view.author.did} ${view.rkey}`, view);
			}
		}

		return views;
	}

	async message(
		space: string,
		viewer: string | null,
		key: MessageKey,
		readingSpace: string = space,
		options: HydrateOptions = {},
	): Promise<MessageView | null> {
		const rows = await fetchMessagesByKey(this.ctx.database, space, [key]);
		const row = rows.get(messageRefKey(key.author, key.rkey));

		if (!row) return null;

		const [view] = await hydrateMessages(this.deps, space, viewer, [row], readingSpace, options);

		if (!view || readingSpace === space) return view ?? null;

		const sources = await this.sourcesFor(readingSpace, options);
		const { placements } = await movedIn(labelReads(this.ctx), readingSpace, sources);
		const placement = placements.get(placementRefKey(row));

		return placement ? { ...view, placement: asTid(placement) } : view;
	}

	async reactions(
		space: string,
		messageAuthor: string,
		messageRkey: string,
		viewer: string | null,
		options: { emoji?: string; limit: number; cursor?: string },
	): Promise<{ reactions: ReactionView[]; cursor?: string } | null> {
		const target = { author: messageAuthor, rkey: messageRkey };

		return reactionPage(this.ctx, space, target, viewer, options);
	}

	async hasUnreadMessages(
		space: string,
		did: string,
		sources: readonly string[],
		cursor?: string,
		candidate?: UnreadCandidate,
	): Promise<boolean> {
		return hasUnreadMessages(this.ctx, space, did, sources, cursor, candidate);
	}

	async countUnreadMentions(
		space: string,
		did: string,
		sources: readonly string[],
		cursor?: string,
	): Promise<number> {
		return countUnreadMentions(this.ctx, space, did, sources, cursor);
	}

	async unreadStatus(
		did: string,
		options: { community?: string; limit?: number } = {},
	): Promise<UnreadStatus[]> {
		return unreadStatus(this.ctx, did, options);
	}
}
