import { customEmojiPolicy, filterCustomEmojiFacets } from "@colibri-social/community";
import {
	asAtUri,
	asDatetime,
	asDatetimeOrUndefined,
	asDid,
	asRecordKey,
	asSpaceRef,
	asTid,
	asUri,
	COLLECTIONS,
	type social,
} from "@colibri-social/lexicons";
import {
	type CurrentLabel,
	hiddenFrom,
	messageLabels,
	messageRefKey,
	movedInto,
} from "@colibri-social/projections";
import { parseSpaceRef, spaceRecordUri } from "@colibri-social/space";
import { inArray } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import { labelReads } from "../label-reads.js";
import { linkUrisOf } from "../link-embeds.js";
import type { DeletedMessageView, HydrateOptions, MessageView } from "./channel.js";
import { attachmentViews, type RawForward, rowAttachments } from "./channel-attachments.js";
import { repairFacets } from "./channel-facets.js";
import {
	fetchMessagesByKey,
	fetchMoved,
	groupBySpace,
	type MessageKey,
	type MessageRow,
} from "./channel-moves.js";
import { type ChannelDeps, readPolicy } from "./channel-policy.js";
import { aggregateReactions, fetchReactionsByTargets } from "./channel-reactions.js";
import { type LinkEmbedView, toLinkEmbedView } from "./embed.js";

type ForwardView = social.colibri.beta.channel.defs.ForwardView;
type LabelView = social.colibri.beta.community.defs.LabelView;

const DEFAULT_EMBED_WAIT_MS = 2_000;

const deletedView = (space: string, key: MessageKey): DeletedMessageView => {
	return {
		$type: "social.colibri.beta.channel.defs#deletedMessageView",
		uri: asAtUri(spaceRecordUri(space, key.author, COLLECTIONS.message, key.rkey)),
		rkey: asRecordKey(key.rkey),
		channel: asSpaceRef(space),
	} as DeletedMessageView;
};

const toLabelViews = (labels: readonly CurrentLabel[]): LabelView[] => {
	return labels.map(
		(label) =>
			({
				src: asDid(label.src),
				val: label.val,
				scope: label.scope ?? undefined,
				reason: label.reason ?? undefined,
				createdAt: asDatetime(label.createdAt),
			}) as LabelView,
	);
};

const movedParents = async (
	ctx: BaseContext,
	space: string,
	keys: readonly MessageKey[],
	sources: readonly string[],
): Promise<{ rows: Map<string, MessageRow>; hidden: Set<string> }> => {
	const rows = new Map<string, MessageRow>();
	const hidden = new Set<string>();

	if (keys.length === 0) return { rows, hidden };

	const wanted = new Set(keys.map((key) => messageRefKey(key.author, key.rkey)));

	const moved = (await movedInto(labelReads(ctx), space, sources)).filter((entry) =>
		wanted.has(messageRefKey(entry.author, entry.rkey)),
	);

	for (const row of await fetchMoved(ctx.database, moved)) {
		rows.set(messageRefKey(row.author, row.rkey), row);
	}

	for (const [source, group] of groupBySpace(rows.values())) {
		for (const key of hiddenFrom(await messageLabels(ctx.database, source, sources, group))) {
			hidden.add(key);
		}
	}

	return { rows, hidden };
};

const spaceNames = async (ctx: BaseContext, spaces: string[]): Promise<Map<string, string>> => {
	const out = new Map<string, string>();

	if (spaces.length === 0) return out;

	const { db, tables } = ctx.database;

	const [channelRows, threadRows] = await Promise.all([
		db
			.select({ space: tables.channels.space, name: tables.channels.name })
			.from(tables.channels)
			.where(inArray(tables.channels.space, spaces)),
		db
			.select({ space: tables.threads.space, name: tables.threads.name })
			.from(tables.threads)
			.where(inArray(tables.threads.space, spaces)),
	]);

	for (const row of [...channelRows, ...threadRows]) out.set(row.space, row.name);

	return out;
};

export const hydrateMessages = async (
	deps: ChannelDeps,
	space: string,
	viewer: string | null,
	page: MessageRow[],
	readingSpace: string = space,
	options: HydrateOptions = {},
): Promise<MessageView[]> => {
	if (page.length === 0) return [];

	const { ctx, actors } = deps;
	const community = parseSpaceRef(space).authority;

	const policy =
		options.policy && space === readingSpace
			? options.policy
			: await readPolicy(ctx, space, viewer);

	const { sources, seesHidden } = policy;

	const parentKeys: MessageKey[] = [];

	for (const row of page) {
		if (row.parentAuthor && row.parentRkey) {
			parentKeys.push({ author: row.parentAuthor, rkey: row.parentRkey });
		}
	}

	const parents = await fetchMessagesByKey(ctx.database, space, parentKeys);

	const moved = await movedParents(
		ctx,
		space,
		parentKeys.filter((key) => !parents.has(messageRefKey(key.author, key.rkey))),
		sources,
	);

	for (const [key, row] of moved.rows) parents.set(key, row);

	const all = [...page, ...parents.values()];
	const authors = [...new Set(all.map((row) => row.author))];
	const subjects = all.map((row) => ({ author: row.author, rkey: row.rkey }));

	const forwardSpaces = [
		...new Set(
			all
				.map((row) => (row.forward as RawForward | null)?.source?.space)
				.filter((ref): ref is string => typeof ref === "string"),
		),
	];

	const linksByRow = new Map(
		page.map((row) => [row, linkUrisOf(row.facets, row.suppressedEmbeds)] as const),
	);

	const forwardLinksByRow = new Map(
		page.map(
			(row) => [row, linkUrisOf((row.forward as RawForward | null)?.facets, undefined)] as const,
		),
	);

	const [profiles, labels, reactionsByTarget, sourceNames, previews] = await Promise.all([
		actors.hydrate(authors),
		messageLabels(ctx.database, space, sources, subjects),
		fetchReactionsByTargets(ctx, space, subjects),
		spaceNames(ctx, forwardSpaces),
		ctx.linkEmbeds.resolve(
			[...linksByRow.values(), ...forwardLinksByRow.values()].flat(),
			options.embedWaitMs ?? DEFAULT_EMBED_WAIT_MS,
		),
	]);

	const embedsOf = (uris: readonly string[] | undefined): LinkEmbedView[] | undefined => {
		const embeds: LinkEmbedView[] = [];

		for (const uri of uris ?? []) {
			const preview = previews.get(uri);

			if (preview) embeds.push(toLinkEmbedView(ctx, preview, uri));
		}

		return embeds.length > 0 ? embeds : undefined;
	};

	const hidden = hiddenFrom(labels);

	if (options.onLatePreviews) {
		for (const [row, uris] of linksByRow) {
			const pending = [...new Set([...uris, ...(forwardLinksByRow.get(row) ?? [])])];
			const unresolved = pending.filter((uri) => !previews.get(uri));

			if (unresolved.length === 0) continue;

			options.onLatePreviews(
				{ space, readingSpace, author: row.author, rkey: row.rkey },
				unresolved,
			);
		}
	}

	const emojiPolicy = customEmojiPolicy(policy.community?.customEmoji);

	const facetsFor = (facets: unknown) => {
		return filterCustomEmojiFacets(
			repairFacets(facets as social.colibri.beta.richtext.facet.Main[] | null),
			emojiPolicy,
			community,
		);
	};

	const withheld = (row: MessageRow): boolean => {
		const key = messageRefKey(row.author, row.rkey);
		const labelled = row.space === space ? hidden.has(key) : moved.hidden.has(key);

		if (!labelled) return false;
		if (seesHidden) return false;

		return row.author !== viewer;
	};

	const buildForward = (row: MessageRow): ForwardView | undefined => {
		const raw = row.forward as RawForward | null;
		const source = raw?.source;

		if (!raw || !source?.space || !source.did || !source.rkey) return undefined;

		let sourceCommunity: string | undefined;

		try {
			sourceCommunity = parseSpaceRef(source.space).authority;
		} catch {
			sourceCommunity = undefined;
		}

		return {
			source: {
				space: asSpaceRef(source.space),
				did: asDid(source.did),
				rkey: asRecordKey(source.rkey),
				cid: source.cid,
			},
			sourceName: sourceNames.get(source.space),
			sourceCommunity: sourceCommunity ? asDid(sourceCommunity) : undefined,
			createdAt: asDatetime(raw.createdAt ?? row.createdAt),
			text: raw.text ?? "",
			facets: facetsFor(raw.facets),
			attachments: attachmentViews(deps, readingSpace, row.author, raw.attachments ?? null, viewer),
			embeds: embedsOf(forwardLinksByRow.get(row)),
		} as ForwardView;
	};

	const buildView = (row: MessageRow, includeParent: boolean): MessageView => {
		const parentKey =
			includeParent && row.parentAuthor && row.parentRkey
				? { author: row.parentAuthor, rkey: row.parentRkey }
				: undefined;

		const parentRow = parentKey
			? parents.get(messageRefKey(parentKey.author, parentKey.rkey))
			: undefined;

		const parent = parentKey
			? parentRow && !withheld(parentRow)
				? ({
						...buildView(parentRow, false),
						$type: "social.colibri.beta.channel.defs#messageView",
					} as MessageView)
				: deletedView(space, parentKey)
			: undefined;

		return {
			uri: asAtUri(spaceRecordUri(row.space, row.author, COLLECTIONS.message, row.rkey)),
			rkey: asRecordKey(row.rkey),
			placement: asTid(row.placement),
			channel: asSpaceRef(row.space),
			author: actors.resolveMessageAuthor(
				row,
				profiles.get(row.author),
				readingSpace,
				viewer,
			) as never,
			text: row.text,
			facets: facetsFor(row.facets),
			createdAt: asDatetime(row.createdAt),
			updatedAt: asDatetimeOrUndefined(row.updatedAt ?? undefined),
			parent,
			forward: buildForward(row),
			attachments: rowAttachments(deps, readingSpace, row, viewer),
			embeds: includeParent ? embedsOf(linksByRow.get(row)) : undefined,
			reactions: aggregateReactions(
				reactionsByTarget.get(messageRefKey(row.author, row.rkey)) ?? [],
				viewer,
			),
			labels: toLabelViews(labels.get(messageRefKey(row.author, row.rkey)) ?? []),
			suppressedEmbeds: (row.suppressedEmbeds as string[] | null)?.map(asUri) ?? undefined,
			legacy: row.fromLegacyRepo ? true : undefined,
		} as MessageView;
	};

	return page.filter((row) => !withheld(row)).map((row) => buildView(row, true));
};
