import {
	type ActorAuthz,
	canRead,
	customEmojiPolicy,
	filterCustomEmojiFacets,
	toChannelState,
} from "@colibri-social/community";
import { mapWithConcurrency } from "@colibri-social/identity";
import {
	asDatetime,
	asDid,
	asRecordKey,
	asSpaceRef,
	CHANNEL_SPACE_TYPES,
	type social,
} from "@colibri-social/lexicons";
import {
	hiddenFrom,
	messageLabels,
	messageRefKey,
	movedOutOfMany,
} from "@colibri-social/projections";
import { and, asc, desc, eq, inArray, lt } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { labelReads } from "../label-reads.js";
import type { ChannelSummary } from "./channel.js";
import {
	attachmentKindOf,
	hasBlob,
	isForward,
	type RawAttachment,
	type RawForward,
} from "./channel-attachments.js";
import { repairFacets } from "./channel-facets.js";
import {
	byPlacementDesc,
	groupBySpace,
	type MessageRow,
	type MovedIn,
	movedInMany,
	placementRefKey,
} from "./channel-moves.js";
import { type ChannelDeps, readPolicy } from "./channel-policy.js";

const SUMMARY_CONCURRENCY = 8;

type ProfileView = social.colibri.beta.actor.defs.ProfileView;

const SUMMARY_SCAN_BATCH = 25;

const isBridged = (row: MessageRow): boolean => {
	return Boolean(row.bridged) && row.author === row.community;
};

const toSummary = (
	channel: string,
	row: MessageRow,
	facets: social.colibri.beta.richtext.facet.Main[] | undefined,
	authorProfile: ProfileView | undefined,
): ChannelSummary => {
	const attachments = ((row.attachments as RawAttachment[] | null) ?? []).filter(hasBlob);
	const firstMime = attachments[0]?.blob?.mimeType;

	return {
		channel: asSpaceRef(channel),
		rkey: asRecordKey(row.rkey),
		author: asDid(row.author),
		...(authorProfile ? { authorProfile } : {}),
		text: row.text,
		...(facets?.length ? { facets } : {}),
		...(firstMime ? { attachmentKind: attachmentKindOf(firstMime) } : {}),
		attachmentCount: attachments.length,
		forward: isForward(row.forward as RawForward | null),
		createdAt: asDatetime(row.createdAt),
	};
};

type MovedAround = { gone: Set<string>; arrived: MovedIn };

const latestVisible = async (
	ctx: AppContext,
	space: string,
	viewer: string,
	authz: ActorAuthz,
	{ gone, arrived }: MovedAround,
): Promise<MessageRow | undefined> => {
	const { sources, seesHidden } = await readPolicy(ctx, space, viewer, authz);

	const keyOf = (row: MessageRow): string => {
		return arrived.placements.get(placementRefKey(row)) ?? row.placement;
	};

	const visible = async (rows: readonly MessageRow[]): Promise<MessageRow[]> => {
		const out: MessageRow[] = [];

		for (const [rowSpace, group] of groupBySpace(rows)) {
			const hidden = hiddenFrom(await messageLabels(ctx.database, rowSpace, sources, group));

			for (const row of group) {
				const withheld =
					hidden.has(messageRefKey(row.author, row.rkey)) && !seesHidden && row.author !== viewer;

				if (!withheld) out.push(row);
			}
		}

		return out.sort((a, b) =>
			byPlacementDesc({ row: a, key: keyOf(a) }, { row: b, key: keyOf(b) }),
		);
	};

	const moved = (await visible(arrived.rows))[0];
	const table = ctx.database.tables.messages;
	let before: string | undefined;

	for (;;) {
		const batch = await ctx.database.db
			.select()
			.from(table)
			.where(
				before ? and(eq(table.space, space), lt(table.placement, before)) : eq(table.space, space),
			)
			.orderBy(desc(table.placement))
			.limit(SUMMARY_SCAN_BATCH);

		const native = (
			await visible(batch.filter((row) => !gone.has(messageRefKey(row.author, row.rkey))))
		)[0];

		if (native) return moved && keyOf(moved) > native.placement ? moved : native;

		const last = batch.at(-1);

		if (batch.length < SUMMARY_SCAN_BATCH || !last) return moved;
		if (moved && keyOf(moved) > last.placement) return moved;

		before = last.placement;
	}
};

export const latestSummaries = async (
	{ ctx, actors }: ChannelDeps,
	spaces: readonly string[],
	community: string,
	viewer: string,
	authz: ActorAuthz,
): Promise<Map<string, ChannelSummary>> => {
	if (spaces.length === 0) return new Map();

	const communityRow = await ctx.loader.community(community);
	const emojiPolicy = customEmojiPolicy(communityRow?.customEmoji);
	const sources = [...new Set([...(communityRow?.labelers ?? []), community])];

	const [goneBySpace, arrivedBySpace] = await Promise.all([
		movedOutOfMany(labelReads(ctx), spaces, sources),
		movedInMany(labelReads(ctx), spaces, sources),
	]);

	const found = await mapWithConcurrency(spaces, SUMMARY_CONCURRENCY, async (space) => {
		const message = await latestVisible(ctx, space, viewer, authz, {
			gone: goneBySpace.get(space) ?? new Set(),
			arrived: arrivedBySpace.get(space) ?? { rows: [], placements: new Map() },
		});

		return message ? ([space, message] as const) : undefined;
	});

	const latest = found.filter((entry) => entry !== undefined);

	const profiles = await actors.hydrate(
		latest.flatMap(([, message]) => (isBridged(message) ? [message.author] : [])),
	);

	return new Map(
		latest.map(([space, message]) => {
			const facets = filterCustomEmojiFacets(
				repairFacets(message.facets as social.colibri.beta.richtext.facet.Main[] | null),
				emojiPolicy,
				community,
			);

			const authorProfile = isBridged(message)
				? actors.resolveMessageAuthor(message, profiles.get(message.author), space, viewer)
				: undefined;

			return [space, toSummary(space, message, facets, authorProfile)] as const;
		}),
	);
};

export const channelSummaries = async (
	deps: ChannelDeps,
	community: string,
	viewer: string,
	authz: ActorAuthz,
): Promise<ChannelSummary[]> => {
	const { ctx } = deps;
	const table = ctx.database.tables.channels;

	const rows = await ctx.database.db
		.select()
		.from(table)
		.where(and(eq(table.community, community), inArray(table.spaceType, CHANNEL_SPACE_TYPES)))
		.orderBy(asc(table.position));

	const scopes = await ctx.loader.categoryScopes(community);

	const readable = rows.filter((row) =>
		canRead(authz, toChannelState(row, row.category ? scopes.get(row.category) : null)),
	);

	const latest = await latestSummaries(
		deps,
		readable.map((row) => row.space),
		community,
		viewer,
		authz,
	);

	return readable.flatMap((row) => latest.get(row.space) ?? []);
};
