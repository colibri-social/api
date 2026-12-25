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
	messageLabelsMany,
	messageRefKey,
	movedOutOfMany,
} from "@colibri-social/projections";
import { and, asc, desc, eq, inArray, lt } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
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
import { type ChannelDeps, hidesModerated, previewsHidden } from "./channel-policy.js";
import { newestMessages } from "./newest-messages.js";

const SUMMARY_CONCURRENCY = 8;

type ProfileView = social.colibri.beta.actor.defs.ProfileView;

const FIRST_LOOK = 5;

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

type HiddenBySpace = ReadonlyMap<string, ReadonlySet<string>>;

type FirstLook = {
	newest: MessageRow[];
	hidden: HiddenBySpace;
};

const hiddenAmong = async (
	ctx: BaseContext,
	rows: readonly MessageRow[],
	sources: readonly string[],
): Promise<HiddenBySpace> => {
	const groups = [...groupBySpace(rows)].map(([space, subjects]) => ({ space, subjects }));
	const labels = await messageLabelsMany(ctx.database, groups, sources);

	return new Map([...labels].map(([space, held]) => [space, hiddenFrom(held)]));
};

const latestVisible = async (
	ctx: BaseContext,
	space: string,
	viewer: string,
	showsHidden: (space: string) => Promise<boolean>,
	sources: readonly string[],
	{ gone, arrived }: MovedAround,
	first: FirstLook,
): Promise<MessageRow | undefined> => {
	const keyOf = (row: MessageRow): string => {
		return arrived.placements.get(placementRefKey(row)) ?? row.placement;
	};

	const visible = async (
		rows: readonly MessageRow[],
		hidden: HiddenBySpace,
	): Promise<MessageRow[]> => {
		const withheld = new Set(
			rows.filter((row) => {
				return (
					row.author !== viewer && hidden.get(row.space)?.has(messageRefKey(row.author, row.rkey))
				);
			}),
		);

		const showsAll = withheld.size > 0 && (await showsHidden(space));

		return rows
			.filter((row) => showsAll || !withheld.has(row))
			.sort((a, b) => byPlacementDesc({ row: a, key: keyOf(a) }, { row: b, key: keyOf(b) }));
	};

	const moved = (await visible(arrived.rows, first.hidden))[0];
	const table = ctx.database.tables.messages;
	let batch = first.newest;
	let hidden = first.hidden;
	let batchSize = FIRST_LOOK;

	for (;;) {
		const staying = batch.filter((row) => !gone.has(messageRefKey(row.author, row.rkey)));
		const native = (await visible(staying, hidden))[0];

		if (native) return moved && keyOf(moved) > native.placement ? moved : native;

		const last = batch.at(-1);

		if (batch.length < batchSize || !last) return moved;
		if (moved && keyOf(moved) > last.placement) return moved;

		batchSize = SUMMARY_SCAN_BATCH;

		batch = await ctx.database.db
			.select()
			.from(table)
			.where(and(eq(table.space, space), lt(table.placement, last.placement)))
			.orderBy(desc(table.placement))
			.limit(batchSize);

		hidden = await hiddenAmong(ctx, batch, sources);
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

	const [goneBySpace, arrivedBySpace, newestBySpace] = await Promise.all([
		movedOutOfMany(labelReads(ctx), spaces, sources),
		movedInMany(labelReads(ctx), spaces, sources),
		newestMessages(ctx.database, spaces, FIRST_LOOK),
	]);

	const hidden = await hiddenAmong(
		ctx,
		[
			...[...newestBySpace.values()].flat(),
			...[...arrivedBySpace.values()].flatMap((arrived) => arrived.rows),
		],
		sources,
	);

	let hides: Promise<boolean> | undefined;

	const viewerHides = () => {
		hides ??= hidesModerated(ctx, viewer, community);

		return hides;
	};

	const showsHidden = (space: string) => {
		return previewsHidden(ctx, space, viewer, authz, viewerHides);
	};

	const found = await mapWithConcurrency(spaces, SUMMARY_CONCURRENCY, async (space) => {
		const message = await latestVisible(
			ctx,
			space,
			viewer,
			showsHidden,
			sources,
			{
				gone: goneBySpace.get(space) ?? new Set(),
				arrived: arrivedBySpace.get(space) ?? { rows: [], placements: new Map() },
			},
			{ newest: newestBySpace.get(space) ?? [], hidden },
		);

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
