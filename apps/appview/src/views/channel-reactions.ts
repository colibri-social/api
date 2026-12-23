import type { BridgedAttribution, ReactionEmojiRef, Schema } from "@colibri-social/appview-db";
import { asDid, asTid } from "@colibri-social/lexicons";
import { hiddenFrom, messageLabels, messageRefKey } from "@colibri-social/projections";
import { and, eq, inArray } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import type { ReactionView } from "./channel.js";
import type { MessageKey } from "./channel-moves.js";
import { readPolicy } from "./channel-policy.js";

type ReactionRow = Schema["reactions"]["$inferSelect"];

type ReactionGroup = {
	first: string;
	reactors: string[];
	bridged: BridgedAttribution[];
	custom?: { rkey: string; ref: ReactionEmojiRef };
};

type ReactionPageOptions = { emoji?: string; limit: number; cursor?: string };

const orderedReactions = (
	rows: ReactionRow[],
	viewer: string | null,
): { position: string; view: ReactionView }[] => {
	const byEmoji = new Map<string, ReactionGroup>();

	for (const row of rows) {
		const group = byEmoji.get(row.emoji) ?? {
			first: row.rkey,
			reactors: [],
			bridged: [],
		};

		if (row.rkey < group.first) group.first = row.rkey;

		if (row.bridged) group.bridged.push(row.bridged);
		else group.reactors.push(row.author);

		if (row.customEmoji && (!group.custom || row.rkey < group.custom.rkey)) {
			group.custom = { rkey: row.rkey, ref: row.customEmoji };
		}

		byEmoji.set(row.emoji, group);
	}

	return [...byEmoji.entries()]
		.map(([emoji, { first, reactors, bridged, custom }]) => ({
			position: `${first}:${emoji}`,
			view: {
				emoji,
				customEmoji: custom
					? { uri: custom.ref.uri, ...(custom.ref.cid ? { cid: custom.ref.cid } : {}) }
					: undefined,
				count: reactors.length + bridged.length,
				reactors: reactors.map(asDid),
				bridgedReactors:
					bridged.length > 0
						? bridged.map((attribution) => ({
								registration: asTid(attribution.registration),
								platform: attribution.platform,
								remoteId: attribution.remoteId,
								name: attribution.name,
							}))
						: undefined,
				viewerReacted: viewer ? reactors.includes(viewer) : undefined,
			} as ReactionView,
		}))
		.sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0));
};

export const aggregateReactions = (rows: ReactionRow[], viewer: string | null): ReactionView[] => {
	return orderedReactions(rows, viewer).map(({ view }) => view);
};

export const fetchReactionsByTargets = async (
	ctx: BaseContext,
	space: string,
	targets: MessageKey[],
): Promise<Map<string, ReactionRow[]>> => {
	const byTarget = new Map<string, ReactionRow[]>();
	const authors = [...new Set(targets.map((target) => target.author))];

	if (authors.length === 0) return byTarget;

	const rkeys = [...new Set(targets.map((target) => target.rkey))];

	const table = ctx.database.tables.reactions;

	const rows = await ctx.database.db
		.select()
		.from(table)
		.where(
			and(
				eq(table.space, space),
				inArray(table.targetAuthor, authors),
				inArray(table.targetRkey, rkeys),
			),
		);

	const wanted = new Set(targets.map((target) => messageRefKey(target.author, target.rkey)));

	for (const row of rows) {
		const key = messageRefKey(row.targetAuthor, row.targetRkey);

		if (!wanted.has(key)) continue;

		const group = byTarget.get(key) ?? [];

		group.push(row);
		byTarget.set(key, group);
	}

	return byTarget;
};

export const reactionPage = async (
	ctx: BaseContext,
	space: string,
	target: MessageKey,
	viewer: string | null,
	options: ReactionPageOptions,
): Promise<{ reactions: ReactionView[]; cursor?: string } | null> => {
	const messages = ctx.database.tables.messages;

	const [message] = await ctx.database.db
		.select({ rkey: messages.rkey })
		.from(messages)
		.where(
			and(
				eq(messages.space, space),
				eq(messages.author, target.author),
				eq(messages.rkey, target.rkey),
			),
		)
		.limit(1);

	if (!message) return null;

	const { sources, seesHidden } = await readPolicy(ctx, space, viewer);

	if (!seesHidden && target.author !== viewer) {
		const hidden = hiddenFrom(await messageLabels(ctx.database, space, sources, [target]));

		if (hidden.has(messageRefKey(target.author, target.rkey))) return null;
	}

	const table = ctx.database.tables.reactions;

	const rows = await ctx.database.db
		.select()
		.from(table)
		.where(
			and(
				eq(table.space, space),
				eq(table.targetAuthor, target.author),
				eq(table.targetRkey, target.rkey),
				options.emoji ? eq(table.emoji, options.emoji) : undefined,
			),
		);

	const grouped = orderedReactions(rows, viewer);
	const after = options.cursor;
	const start = after ? grouped.findIndex((group) => group.position > after) : 0;
	const from = start === -1 ? grouped.length : start;
	const page = grouped.slice(from, from + options.limit);
	const cursor = from + options.limit < grouped.length ? page.at(-1)?.position : undefined;

	return { reactions: page.map(({ view }) => view), cursor };
};
