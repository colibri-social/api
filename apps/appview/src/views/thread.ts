import type { Schema } from "@colibri-social/appview-db";
import {
	type ActorAuthz,
	type ChannelState,
	canCloseThread,
	canDeleteThread,
	canLockThread,
	canManageThread,
	canPostInThread,
	canReadThread,
	canRenameThread,
	isPrivateThread,
	type ThreadState,
} from "@colibri-social/community";
import { mapWithConcurrency } from "@colibri-social/identity";
import {
	asDatetime,
	asDid,
	asRecordKey,
	asSpaceRef,
	asTid,
	type social,
} from "@colibri-social/lexicons";
import {
	extractMentionedDids,
	extractMentionedRoles,
	MENTION_ROLES_PERMISSION,
} from "@colibri-social/notifications";
import { movedInto, movedIntoMany } from "@colibri-social/projections";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import { labelReads } from "../label-reads.js";
import type { ChannelViews } from "./channel.js";
import { CHANNEL_CHECK_CONCURRENCY } from "./channel-unread.js";
import { followedThreads } from "./thread-follows.js";
import {
	channelStates,
	messageCounts,
	recentParticipants,
	viewerCursors,
	viewerMutes,
} from "./thread-state.js";
import { threadUnreadCandidates, unreadChecks } from "./unread-candidates.js";

export type ThreadView = social.colibri.beta.thread.defs.ThreadView;

export type ThreadRow = Schema["threads"]["$inferSelect"];

export type ThreadViewOptions = {
	anchorMessages?: boolean;
	granted?: ReadonlySet<string>;
};

export const toThreadState = (row: ThreadRow): ThreadState => {
	return {
		space: row.space,
		skey: row.skey,
		channel: row.channel,
		createdBy: row.createdBy,
		visibleToRoles: row.visibleToRoles,
		visibleToMembers: row.visibleToMembers,
		closedAt: row.closedAt,
		locked: row.locked,
	};
};

export const anchorOf = (row: ThreadRow) => {
	return row.anchorSpace && row.anchorAuthor && row.anchorRkey
		? { space: row.anchorSpace, did: row.anchorAuthor, rkey: row.anchorRkey, cid: row.anchorCid }
		: null;
};

export class ThreadViews {
	constructor(
		private readonly ctx: BaseContext,
		private readonly channels: ChannelViews,
	) {}

	async row(space: string): Promise<ThreadRow | null> {
		return this.ctx.loader.threadRow(space);
	}

	async rowsInChannel(channel: string): Promise<ThreadRow[]> {
		const table = this.ctx.database.tables.threads;

		return this.ctx.database.db
			.select()
			.from(table)
			.where(eq(table.channel, channel))
			.orderBy(desc(table.lastActivityAt));
	}

	async anchoredIn(space: string, keys: Array<{ author: string; rkey: string }>) {
		if (keys.length === 0) return [];

		const table = this.ctx.database.tables.threads;
		const rkeys = [...new Set(keys.map((key) => key.rkey))];

		const rows = await this.ctx.database.db
			.select()
			.from(table)
			.where(and(eq(table.anchorSpace, space), inArray(table.anchorRkey, rkeys)));

		const wanted = new Set(keys.map((key) => `${key.author} ${key.rkey}`));

		return rows.filter((row) => wanted.has(`${row.anchorAuthor} ${row.anchorRkey}`));
	}

	private async anchorMessage(
		anchor: { space: string; did: string; rkey: string },
		viewer: string,
	): Promise<ThreadView["anchorMessage"]> {
		try {
			const view = await this.channels.message(anchor.space, viewer, {
				author: anchor.did,
				rkey: anchor.rkey,
			});

			if (!view) return undefined;

			return {
				...view,
				$type: "social.colibri.beta.channel.defs#messageView",
			} as ThreadView["anchorMessage"];
		} catch (error) {
			this.ctx.log.warn(
				{ space: anchor.space, rkey: anchor.rkey, err: error },
				"thread.anchorMessageFailed",
			);

			return undefined;
		}
	}

	async views(
		rows: ThreadRow[],
		authz: ActorAuthz,
		viewer: string,
		options: ThreadViewOptions = {},
	): Promise<ThreadView[]> {
		if (rows.length === 0) return [];

		const channels = await channelStates(
			this.ctx,
			rows.map((row) => row.channel),
		);

		const readable = rows.filter((row) => {
			const channel = channels.get(row.channel);

			if (!channel) return false;
			if (options.granted?.has(row.space)) return true;

			return canReadThread(authz, channel, toThreadState(row));
		});

		if (readable.length === 0) return [];

		const spaces = readable.map((row) => row.space);
		const sources = await this.channels.labelSources(authz.community);

		const [
			counts,
			followed,
			muted,
			cursors,
			lastMessages,
			candidates,
			movedInBySpace,
			participants,
		] = await Promise.all([
			messageCounts(this.ctx, spaces),
			followedThreads(this.ctx, viewer, sources, spaces),
			viewerMutes(this.ctx, spaces, viewer),
			viewerCursors(
				this.ctx,
				authz.community,
				readable.map((row) => row.skey),
				viewer,
			),
			this.channels.latestSummaries(spaces, authz.community, viewer, authz),
			threadUnreadCandidates(this.ctx, viewer, readable, sources),
			movedIntoMany(labelReads(this.ctx), spaces, sources),
			recentParticipants(this.ctx, spaces),
		]);

		return mapWithConcurrency(readable, CHANNEL_CHECK_CONCURRENCY, async (row) => {
			const channel = channels.get(row.channel) as ChannelState;
			const state = toThreadState(row);
			const cursor = cursors.get(row.skey);
			const anchor = anchorOf(row);
			const movedIn = movedInBySpace.get(row.space) ?? [];
			const checks = unreadChecks(candidates.get(row.space));

			const [hasUnread, unreadMentions, anchorMessage] = await Promise.all([
				checks.messages
					? this.channels.hasUnreadMessages(row.space, viewer, sources, cursor)
					: false,
				checks.mentions ? this.channels.countUnreadMentions(row.space, viewer, sources, cursor) : 0,
				options.anchorMessages && anchor ? this.anchorMessage(anchor, viewer) : undefined,
			]);

			return {
				space: asSpaceRef(row.space),
				channel: asSpaceRef(row.channel),
				community: asDid(row.community),
				name: row.name,
				anchor: anchor
					? {
							space: asSpaceRef(anchor.space),
							did: asDid(anchor.did),
							rkey: asRecordKey(anchor.rkey),
							cid: anchor.cid ?? undefined,
						}
					: undefined,
				anchorMessage: anchorMessage ?? undefined,
				createdBy: asDid(row.createdBy),
				createdAt: asDatetime(row.createdAt),
				lastActivityAt: asDatetime(row.lastActivityAt),
				messageCount: (counts.get(row.space) ?? 0) + movedIn.length,
				movedInCount: movedIn.length,
				lastMessage: lastMessages.get(row.space),
				participants: (participants.get(row.space) ?? []).map(asDid),
				private: isPrivateThread(state),
				visibleToRoles: row.visibleToRoles.map(asRecordKey),
				visibleToMembers: row.visibleToMembers.map(asDid),
				closedAt: row.closedAt ? asDatetime(row.closedAt) : undefined,
				locked: row.locked || undefined,
				viewer: {
					canRead: true,
					canPost: canPostInThread(authz, channel, state),
					canManage: canManageThread(authz, channel),
					canEdit: canRenameThread(authz, channel, state),
					canClose: canCloseThread(authz, channel, state),
					canDelete: canDeleteThread(authz, channel, state),
					canLock: canLockThread(authz, channel),
					following: followed.has(row.space),
					muted: muted.has(row.space),
					hasUnread,
					unreadMentions,
					cursor: cursor ? asTid(cursor) : undefined,
				},
			} as ThreadView;
		});
	}

	async members(row: ThreadRow): Promise<string[]> {
		const channel = await this.ctx.loader.channel(row.channel);

		if (!channel) return [];

		const messageTable = this.ctx.database.tables.messages;
		const followTable = this.ctx.database.tables.threadFollows;
		const leftTable = this.ctx.database.tables.leftThreads;
		const sources = await this.channels.labelSources(row.community);

		const [messageRows, movedIn, followRows, leftRows, roles] = await Promise.all([
			this.ctx.database.db
				.select({ author: messageTable.author, facets: messageTable.facets })
				.from(messageTable)
				.where(eq(messageTable.space, row.space))
				.orderBy(desc(messageTable.placement)),
			movedInto(labelReads(this.ctx), row.space, sources),
			this.ctx.database.db
				.select({ did: followTable.did })
				.from(followTable)
				.where(eq(followTable.space, row.space)),
			this.ctx.database.db
				.select({ did: leftTable.did })
				.from(leftTable)
				.where(eq(leftTable.space, row.space)),
			this.ctx.loader.roles(row.community),
		]);

		const baseline = await this.ctx.loader.baseline(row.community);
		const memberTable = this.ctx.database.tables.members;

		const memberRows = await this.ctx.database.db
			.select()
			.from(memberTable)
			.where(eq(memberTable.community, row.community));

		const membersByDid = new Map(memberRows.map((member) => [member.did, member]));
		const rolesByKey = new Map(roles.map((role) => [role.rkey, role]));

		const canMentionAnyRole = (author: string): boolean => {
			if (author === row.community) return true;

			const held = membersByDid.get(author)?.roles ?? [];

			return held.some((key) =>
				rolesByKey.get(key)?.permissions.includes(MENTION_ROLES_PERMISSION),
			);
		};

		const posters: string[] = [];
		const mentioned: string[] = [];
		const mentionedRoles = new Set<string>();

		for (const message of messageRows) {
			posters.push(message.author);

			const facets = message.facets ?? [];

			mentioned.push(...extractMentionedDids(facets));

			for (const key of extractMentionedRoles(facets)) {
				const role = rolesByKey.get(key);

				if (!role || role.isDefault || mentionedRoles.has(key)) continue;
				if (role.mentionable || canMentionAnyRole(message.author)) mentionedRoles.add(key);
			}
		}

		for (const moved of movedIn) posters.push(moved.author);

		const roleMembers = memberRows
			.filter((member) => member.roles.some((key) => mentionedRoles.has(key)))
			.map((member) => member.did);

		const candidates = [
			...(row.anchorAuthor ? [row.anchorAuthor] : []),
			...posters,
			...mentioned,
			...roleMembers,
			...followRows.map((follow) => follow.did),
		];

		const followers = new Set(followRows.map((follow) => follow.did));
		const left = new Set(leftRows.map((entry) => entry.did));
		const state = toThreadState(row);
		const out: string[] = [];
		const seen = new Set<string>();

		for (const did of candidates) {
			if (seen.has(did)) continue;

			seen.add(did);

			if (left.has(did) && !followers.has(did)) continue;

			const member = membersByDid.get(did);

			if (!member) continue;

			const authz: ActorAuthz = {
				actor: did,
				community: row.community,
				isOwner: false,
				isBanned: false,
				member: {
					did,
					roles: member.roles,
					joinedAt: member.joinedAt,
					nickname: member.nickname,
				},
				roles: member.roles.flatMap((key) => rolesByKey.get(key) ?? []),
				baseline,
			};

			if (canReadThread(authz, channel, state)) out.push(did);
		}

		return out;
	}

	async bridgeReadable(rows: ThreadRow[], bridge: string): Promise<Set<string>> {
		const granted = await Promise.all(
			rows.map(async (row) => {
				return (await this.ctx.bridges.mayRead(bridge, row.space)) ? row.space : null;
			}),
		);

		return new Set(granted.filter((space): space is string => space !== null));
	}

	async view(
		row: ThreadRow,
		authz: ActorAuthz,
		viewer: string,
		options: ThreadViewOptions = {},
	): Promise<ThreadView | null> {
		const [view] = await this.views([row], authz, viewer, options);

		return view ?? null;
	}
}
