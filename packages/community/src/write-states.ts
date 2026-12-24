import type { Queryable, Schema } from "@colibri-social/appview-db";
import { SPACE_TYPES } from "@colibri-social/lexicons";
import { and, desc, eq, inArray, is, type SQL, sql } from "drizzle-orm";
import { PgColumn } from "drizzle-orm/pg-core";
import type { ActorAuthz, ChannelState, ThreadState } from "./authz.js";
import {
	baselineWithout,
	offeredDefaultsKey,
	parseOffered,
	toCategoryScope,
	toChannelState,
	toRole,
	toThread,
} from "./loader-rows.js";

export type WriteStates = {
	authz: ActorAuthz;
	channel: ChannelState | null;
	thread: ThreadState | null;
};

export type WriteTarget = {
	community: string;
	actor: string;
	space: string;
	spaceType: string;
};

const heldRoles = (tables: Schema): SQL => {
	const { members, roles } = tables;

	if (is(members.roles, PgColumn)) {
		return sql`${roles.rkey} in (select jsonb_array_elements_text(${members.roles}))`;
	}

	return sql`${roles.rkey} in (select value from json_each(${members.roles}))`;
};

export const loadWriteStates = async (
	db: Queryable,
	tables: Schema,
	{ community, actor, space, spaceType }: WriteTarget,
): Promise<WriteStates> => {
	const { categories, channels, members, moderationLog, roles, serviceState, threads } = tables;

	const latestAction = db
		.select({ action: moderationLog.action })
		.from(moderationLog)
		.where(
			and(
				eq(moderationLog.community, community),
				eq(moderationLog.subject, actor),
				inArray(moderationLog.action, ["ban", "unban"]),
			),
		)
		.orderBy(desc(moderationLog.rkey))
		.limit(1);

	const offered = db
		.select({ value: serviceState.value })
		.from(serviceState)
		.where(eq(serviceState.key, offeredDefaultsKey(community)))
		.limit(1);

	const inThread = spaceType === SPACE_TYPES.channelThread;

	const rows = await db
		.select({
			latestAction: sql<string | null>`(${latestAction})`,
			offered: sql<string | null>`(${offered})`,
			member: members,
			role: roles,
			thread: threads,
			channel: channels,
			category: categories,
		})
		.from(sql`(select 1) as target`)
		.leftJoin(members, and(eq(members.community, community), eq(members.did, actor)))
		.leftJoin(roles, and(eq(roles.community, community), heldRoles(tables)))
		.leftJoin(threads, inThread ? eq(threads.space, space) : sql`false`)
		.leftJoin(channels, eq(channels.space, inThread ? threads.channel : space))
		.leftJoin(
			categories,
			and(eq(categories.community, channels.community), eq(categories.rkey, channels.category)),
		)
		.orderBy(desc(roles.position));

	const [first] = rows;

	const base = {
		actor,
		community,
		isOwner: false,
		isBanned: first?.latestAction === "ban",
	};

	const member = first?.member;

	const authz: ActorAuthz = member
		? {
				...base,
				member: {
					did: member.did,
					roles: member.roles,
					joinedAt: member.joinedAt,
					nickname: member.nickname,
				},
				roles: rows.flatMap((row) => (row.role ? [toRole(row.role)] : [])),
				baseline: baselineWithout(first.offered ? parseOffered(first.offered) : []),
			}
		: { ...base, member: null, roles: [] };

	return {
		authz,
		channel: first?.channel
			? toChannelState(first.channel, first.category ? toCategoryScope(first.category) : null)
			: null,
		thread: first?.thread ? toThread(first.thread) : null,
	};
};
