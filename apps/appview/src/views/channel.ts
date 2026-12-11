import type { BridgedAttribution, ReactionEmojiRef, Schema } from "@colibri-social/appview-db";
import { isResizableImage, type Variant } from "@colibri-social/blobs";
import {
	type ActorAuthz,
	type CategoryScope,
	canRead,
	customEmojiPolicy,
	filterCustomEmojiFacets,
	has,
	toChannelState,
} from "@colibri-social/community";
import {
	asAtUri,
	asDatetime,
	asDatetimeOrUndefined,
	asDid,
	asRecordKey,
	asSpaceRef,
	asTid,
	asUri,
	blobCid,
	CHANNEL_SPACE_TYPES,
	COLLECTIONS,
	type social,
} from "@colibri-social/lexicons";
import {
	type CurrentLabel,
	hiddenFrom,
	type MovedMessage,
	messageLabels,
	messageRefKey,
	movedInto,
	movedOutOf,
	movedPlacementKey,
	movedPlacements,
} from "@colibri-social/projections";
import { parseSpaceRef, spaceRecordUri } from "@colibri-social/space";
import { and, asc, desc, eq, gt, gte, inArray, lt, lte, ne, or, sql } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { linkUrisOf } from "../link-embeds.js";
import type { ActorViews } from "./actor.js";
import { repairFacets } from "./channel-facets.js";
import { type LinkEmbedView, toLinkEmbedView } from "./embed.js";

export type MessageView = social.colibri.beta.channel.defs.MessageView;
export type AttachmentView = social.colibri.beta.channel.defs.AttachmentView;
export type ReactionView = social.colibri.beta.channel.defs.ReactionView;
export type UnreadStatus = social.colibri.beta.channel.defs.UnreadStatus;
export type DeletedMessageView = social.colibri.beta.channel.defs.DeletedMessageView;
type ForwardView = social.colibri.beta.channel.defs.ForwardView;
export type ChannelSummary = social.colibri.beta.channel.defs.ChannelSummary;
type LabelView = social.colibri.beta.community.defs.LabelView;
type ProfileView = social.colibri.beta.actor.defs.ProfileView;

type ChannelRow = Schema["channels"]["$inferSelect"];
type CommunityRow = Schema["communities"]["$inferSelect"];
type MessageRow = Schema["messages"]["$inferSelect"];
type ReactionRow = Schema["reactions"]["$inferSelect"];

type MessageKey = { author: string; rkey: string };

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
	policy?: ReadPolicy;
};

const DEFAULT_EMBED_WAIT_MS = 2_000;

type Placed = { row: MessageRow; key: string };

type MovedIn = { rows: MessageRow[]; placements: Map<string, string> };

const placementRefKey = (row: MessageRow): string => {
	return movedPlacementKey(row.space, row.author, row.rkey);
};

const byPlacementDesc = (a: Placed, b: Placed): number => {
	return a.key < b.key ? 1 : a.key > b.key ? -1 : 0;
};

type RawAttachment = {
	blob?: { ref?: unknown; mimeType?: string; size?: number };
	name?: string;
	width?: number;
	height?: number;
	spoiler?: boolean;
	alt?: string;
};

const isDimension = (value: unknown): value is number => {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
};

type RawForward = {
	source?: { space?: string; did?: string; rkey?: string; cid?: string };
	createdAt?: string;
	text?: string;
	facets?: unknown[];
	attachments?: RawAttachment[];
};

const SUMMARY_SCAN_BATCH = 25;

const hasBlob = (item: RawAttachment): boolean => {
	return Boolean(blobCid(item.blob) && item.blob?.mimeType);
};

const isForward = (raw: RawForward | null): boolean => {
	return Boolean(raw?.source?.space && raw.source.did && raw.source.rkey);
};

const isBridged = (row: MessageRow): boolean => {
	return Boolean(row.bridged) && row.author === row.community;
};

const attachmentKindOf = (mimeType: string) => {
	if (mimeType === "image/gif") return "gif";
	if (mimeType.startsWith("image/")) return "image";
	if (mimeType.startsWith("video/")) return "video";

	return "file";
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

export class ChannelViews {
	constructor(
		private readonly ctx: AppContext,
		private readonly actors: ActorViews,
	) {}

	private blobUrl(
		did: string,
		cid: string,
		space: string,
		viewer: string | null,
		variant?: Variant,
	): string {
		return this.actors.spaceBlobUrl(did, cid, space, viewer, variant);
	}

	private repoBlobUrl(did: string, cid: string, variant?: Variant): string {
		const url = new URL("/xrpc/social.colibri.beta.blob.get", this.ctx.config.PUBLIC_URL);

		url.searchParams.set("did", did);
		url.searchParams.set("cid", cid);

		if (variant) url.searchParams.set("variant", variant);

		return url.toString();
	}

	private signFor(url: string, viewer: string): string {
		return this.actors.signForViewer(url, viewer);
	}

	forViewer(message: MessageView, viewer: string): MessageView {
		const isMessage = message.parent?.$type === "social.colibri.beta.channel.defs#messageView";

		const parent = isMessage
			? this.forViewer(message.parent as MessageView, viewer)
			: message.parent;

		const signAll = (attachments: readonly AttachmentView[]): AttachmentView[] => {
			return attachments.map(
				(attachment) =>
					({
						...attachment,
						url: asUri(this.signFor(attachment.url, viewer)),
						...(attachment.previewUrl
							? { previewUrl: asUri(this.signFor(attachment.previewUrl, viewer)) }
							: {}),
					}) as AttachmentView,
			);
		};

		const author =
			message.author.bridge && message.author.avatar
				? { ...message.author, avatar: asUri(this.signFor(message.author.avatar, viewer)) }
				: message.author;

		const forwardAttachments = message.forward?.attachments ?? [];

		const forward = message.forward
			? ({ ...message.forward, attachments: signAll(forwardAttachments) } as ForwardView)
			: undefined;

		if (
			message.attachments.length === 0 &&
			forwardAttachments.length === 0 &&
			parent === message.parent &&
			author === message.author
		) {
			return message;
		}

		return {
			...message,
			author,
			parent,
			forward: forward ?? message.forward,
			attachments: signAll(message.attachments),
		} as MessageView;
	}

	private attachmentViews(
		space: string,
		author: string,
		raw: RawAttachment[] | null,
		viewer: string | null,
		fromRepo = false,
	): AttachmentView[] {
		const out: AttachmentView[] = [];

		for (const item of raw ?? []) {
			const cid = blobCid(item.blob);
			const mimeType = item.blob?.mimeType;

			if (!cid || !mimeType) continue;

			const link = (variant?: Variant) => {
				return asUri(
					fromRepo
						? this.repoBlobUrl(author, cid, variant)
						: this.blobUrl(author, cid, space, viewer, variant),
				);
			};

			out.push({
				url: link(),
				...(isResizableImage(mimeType) ? { previewUrl: link("timeline") } : {}),
				name: item.name,
				mimeType,
				size: item.blob?.size,
				...(isDimension(item.width) && isDimension(item.height)
					? { width: item.width, height: item.height }
					: {}),
				...(item.spoiler === true ? { spoiler: true } : {}),
				...(typeof item.alt === "string" && item.alt ? { alt: item.alt } : {}),
			} as AttachmentView);
		}

		return out;
	}

	private attachments(space: string, row: MessageRow, viewer: string | null): AttachmentView[] {
		return this.attachmentViews(
			space,
			row.author,
			row.attachments as RawAttachment[] | null,
			viewer,
			row.fromLegacyRepo,
		);
	}

	private aggregateReactions(rows: ReactionRow[], viewer: string | null): ReactionView[] {
		return this.orderedReactions(rows, viewer).map(({ view }) => view);
	}

	private orderedReactions(
		rows: ReactionRow[],
		viewer: string | null,
	): { position: string; view: ReactionView }[] {
		const byEmoji = new Map<
			string,
			{
				first: string;
				reactors: string[];
				bridged: BridgedAttribution[];
				custom?: { rkey: string; ref: ReactionEmojiRef };
			}
		>();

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
	}

	async labelSources(community: string): Promise<string[]> {
		const row = await this.ctx.loader.community(community);

		return [...new Set([...(row?.labelers ?? []), community])];
	}

	private async readPolicy(
		space: string,
		viewer: string | null,
		authz?: ActorAuthz,
	): Promise<ReadPolicy> {
		const community = parseSpaceRef(space).authority;

		const [row, viewerAuthz] = await Promise.all([
			this.ctx.loader.community(community),
			viewer ? (authz ?? this.ctx.loader.authz(community, viewer)) : undefined,
		]);

		return {
			community: row,
			sources: [...new Set([...(row?.labelers ?? []), community])],
			seesHidden: viewerAuthz ? await this.seesHidden(viewerAuthz, space) : false,
		};
	}

	private async seesHidden(authz: ActorAuthz, space: string): Promise<boolean> {
		const parsed = parseSpaceRef(space);
		const { channel } = await this.ctx.loader.spaceStates(parsed.uri, parsed.spaceType);

		return has(authz, "label.apply", channel);
	}

	private async labelPolicy(
		space: string,
		viewer: string | null,
	): Promise<{ sources: string[]; seesHidden: boolean }> {
		const { sources, seesHidden } = await this.readPolicy(space, viewer);

		return { sources, seesHidden };
	}

	private deletedView(space: string, key: MessageKey): DeletedMessageView {
		return {
			$type: "social.colibri.beta.channel.defs#deletedMessageView",
			uri: asAtUri(spaceRecordUri(space, key.author, COLLECTIONS.message, key.rkey)),
			rkey: asRecordKey(key.rkey),
			channel: asSpaceRef(space),
		} as DeletedMessageView;
	}

	private toLabelViews(labels: readonly CurrentLabel[]): LabelView[] {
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
	}

	private async fetchMessagesByKey(
		space: string,
		keys: MessageKey[],
	): Promise<Map<string, MessageRow>> {
		const unique = [
			...new Map(keys.map((key) => [messageRefKey(key.author, key.rkey), key])).values(),
		];

		if (unique.length === 0) return new Map();

		const table = this.ctx.database.tables.messages;

		const rows = await this.ctx.database.db
			.select()
			.from(table)
			.where(
				and(
					eq(table.space, space),
					or(...unique.map((key) => and(eq(table.author, key.author), eq(table.rkey, key.rkey)))),
				),
			);

		return new Map(rows.map((row) => [messageRefKey(row.author, row.rkey), row]));
	}

	private async fetchReactionsByTargets(
		space: string,
		targets: MessageKey[],
	): Promise<Map<string, ReactionRow[]>> {
		const byTarget = new Map<string, ReactionRow[]>();
		const authors = [...new Set(targets.map((target) => target.author))];

		if (authors.length === 0) return byTarget;

		const rkeys = [...new Set(targets.map((target) => target.rkey))];

		const table = this.ctx.database.tables.reactions;

		const rows = await this.ctx.database.db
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
	): Promise<{ messages: MessageView[]; cursor?: string; forwardCursor?: string }> {
		const policy = hydration.policy ?? (await this.readPolicy(space, viewer, options.authz));
		const withPolicy = { ...hydration, policy };

		if (options.around !== undefined) {
			return this.messagesAround(space, viewer, options.around, options.limit, withPolicy);
		}

		return this.page(space, viewer, options, withPolicy);
	}

	private async messagesAround(
		space: string,
		viewer: string | null,
		around: string,
		limit: number,
		hydration: HydrateOptions,
	): Promise<{ messages: MessageView[]; cursor?: string; forwardCursor?: string }> {
		const sources =
			hydration.policy?.sources ?? (await this.labelSources(parseSpaceRef(space).authority));

		const placement = await this.placementOf(space, around, sources);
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
		options: { limit: number; cursor?: string; reverse?: boolean; inclusive?: boolean },
		hydration: HydrateOptions = {},
	): Promise<{ messages: MessageView[]; cursor?: string }> {
		const limit = options.limit;
		const reverse = options.reverse ?? false;
		const inclusive = options.inclusive ?? false;

		const sources =
			hydration.policy?.sources ?? (await this.labelSources(parseSpaceRef(space).authority));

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
			movedOutOf(this.ctx.database, space, sources),
			this.movedIn(space, sources),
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
		const table = this.ctx.database.tables.channels;

		const rows = await this.ctx.database.db
			.select()
			.from(table)
			.where(and(eq(table.community, community), inArray(table.spaceType, CHANNEL_SPACE_TYPES)))
			.orderBy(asc(table.position));

		const scopes = await this.ctx.loader.categoryScopes(community);

		const readable = rows.filter((row) =>
			canRead(authz, toChannelState(row, row.category ? scopes.get(row.category) : null)),
		);

		const latest = await this.latestSummaries(
			readable.map((row) => row.space),
			community,
			viewer,
		);

		return readable.flatMap((row) => latest.get(row.space) ?? []);
	}

	async latestSummaries(
		spaces: readonly string[],
		community: string,
		viewer: string,
	): Promise<Map<string, ChannelSummary>> {
		if (spaces.length === 0) return new Map();

		const communityRow = await this.ctx.loader.community(community);
		const emojiPolicy = customEmojiPolicy(communityRow?.customEmoji);

		const found = await Promise.all(
			spaces.map(async (space) => {
				const message = await this.latestVisible(space, viewer);

				return message ? ([space, message] as const) : undefined;
			}),
		);

		const latest = found.filter((entry) => entry !== undefined);

		const profiles = await this.actors.hydrate(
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
					? this.actors.resolveMessageAuthor(message, profiles.get(message.author), space, viewer)
					: undefined;

				return [space, toSummary(space, message, facets, authorProfile)] as const;
			}),
		);
	}

	private async latestVisible(space: string, viewer: string): Promise<MessageRow | undefined> {
		const { sources, seesHidden } = await this.labelPolicy(space, viewer);

		const [gone, arrived] = await Promise.all([
			movedOutOf(this.ctx.database, space, sources),
			this.movedIn(space, sources),
		]);

		const keyOf = (row: MessageRow): string => {
			return arrived.placements.get(placementRefKey(row)) ?? row.placement;
		};

		const visible = async (rows: readonly MessageRow[]): Promise<MessageRow[]> => {
			const bySpace = new Map<string, MessageRow[]>();

			for (const row of rows) bySpace.set(row.space, [...(bySpace.get(row.space) ?? []), row]);

			const out: MessageRow[] = [];

			for (const [rowSpace, group] of bySpace) {
				const hidden = hiddenFrom(await messageLabels(this.ctx.database, rowSpace, sources, group));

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
		const table = this.ctx.database.tables.messages;
		let before: string | undefined;

		for (;;) {
			const batch = await this.ctx.database.db
				.select()
				.from(table)
				.where(
					before
						? and(eq(table.space, space), lt(table.placement, before))
						: eq(table.space, space),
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
	}

	private async movedIn(space: string, sources: readonly string[]): Promise<MovedIn> {
		const moved = await movedInto(this.ctx.database, space, sources);
		const rows = await this.fetchMoved(moved);
		const byKey = new Map(rows.map((row) => [placementRefKey(row), row]));

		const placements = movedPlacements(
			moved.flatMap((entry) => {
				const row = byKey.get(movedPlacementKey(entry.source, entry.author, entry.rkey));

				return row ? [{ ...entry, placement: row.placement }] : [];
			}),
		);

		return { rows, placements };
	}

	private async placementOf(
		space: string,
		key: string,
		sources: readonly string[],
	): Promise<string> {
		const table = this.ctx.database.tables.messages;

		const [native, gone, arrived] = await Promise.all([
			this.ctx.database.db
				.select({ author: table.author, placement: table.placement })
				.from(table)
				.where(and(eq(table.space, space), eq(table.rkey, key))),
			movedOutOf(this.ctx.database, space, sources),
			this.movedIn(space, sources),
		]);

		const here = native.find((row) => !gone.has(messageRefKey(row.author, key)));

		if (here) return here.placement;

		const moved = arrived.rows.find((row) => row.rkey === key);

		return moved ? (arrived.placements.get(placementRefKey(moved)) ?? moved.placement) : key;
	}

	private async fetchMoved(moved: readonly MovedMessage[]): Promise<MessageRow[]> {
		if (moved.length === 0) return [];

		const bySpace = new Map<string, MovedMessage[]>();

		for (const entry of moved) {
			const held = bySpace.get(entry.source) ?? [];

			held.push(entry);
			bySpace.set(entry.source, held);
		}

		const out: MessageRow[] = [];

		for (const [source, entries] of bySpace) {
			const rows = await this.fetchMessagesByKey(source, entries);

			for (const entry of entries) {
				const row = rows.get(messageRefKey(entry.author, entry.rkey));

				if (row) out.push(row);
			}
		}

		return out;
	}

	private async hydrateAcrossSpaces(
		viewer: string | null,
		rows: MessageRow[],
		readingSpace: string,
		options: HydrateOptions = {},
	): Promise<Map<string, MessageView>> {
		const bySpace = new Map<string, MessageRow[]>();

		for (const row of rows) {
			const held = bySpace.get(row.space) ?? [];

			held.push(row);
			bySpace.set(row.space, held);
		}

		const views = new Map<string, MessageView>();

		for (const [space, group] of bySpace) {
			for (const view of await this.hydrate(space, viewer, group, readingSpace, options)) {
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
		const rows = await this.fetchMessagesByKey(space, [key]);
		const row = rows.get(messageRefKey(key.author, key.rkey));

		if (!row) return null;

		const [view] = await this.hydrate(space, viewer, [row], readingSpace, options);

		if (!view || readingSpace === space) return view ?? null;

		const sources =
			options.policy?.sources ?? (await this.labelSources(parseSpaceRef(readingSpace).authority));

		const { placements } = await this.movedIn(readingSpace, sources);
		const placement = placements.get(placementRefKey(row));

		return placement ? { ...view, placement: asTid(placement) } : view;
	}

	private async movedParents(
		space: string,
		keys: readonly MessageKey[],
		sources: readonly string[],
	): Promise<{ rows: Map<string, MessageRow>; hidden: Set<string> }> {
		const rows = new Map<string, MessageRow>();
		const hidden = new Set<string>();

		if (keys.length === 0) return { rows, hidden };

		const wanted = new Set(keys.map((key) => messageRefKey(key.author, key.rkey)));

		const moved = (await movedInto(this.ctx.database, space, sources)).filter((entry) =>
			wanted.has(messageRefKey(entry.author, entry.rkey)),
		);

		for (const row of await this.fetchMoved(moved)) {
			rows.set(messageRefKey(row.author, row.rkey), row);
		}

		const bySpace = new Map<string, MessageRow[]>();

		for (const row of rows.values()) {
			bySpace.set(row.space, [...(bySpace.get(row.space) ?? []), row]);
		}

		for (const [source, group] of bySpace) {
			for (const key of hiddenFrom(
				await messageLabels(this.ctx.database, source, sources, group),
			)) {
				hidden.add(key);
			}
		}

		return { rows, hidden };
	}

	private async spaceNames(spaces: string[]): Promise<Map<string, string>> {
		const out = new Map<string, string>();

		if (spaces.length === 0) return out;

		const { db, tables } = this.ctx.database;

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
	}

	private async hydrate(
		space: string,
		viewer: string | null,
		page: MessageRow[],
		readingSpace: string = space,
		options: HydrateOptions = {},
	): Promise<MessageView[]> {
		if (page.length === 0) return [];

		const community = parseSpaceRef(space).authority;

		const policy =
			options.policy && space === readingSpace
				? options.policy
				: await this.readPolicy(space, viewer);

		const { sources, seesHidden } = policy;

		const parentKeys: MessageKey[] = [];

		for (const row of page) {
			if (row.parentAuthor && row.parentRkey) {
				parentKeys.push({ author: row.parentAuthor, rkey: row.parentRkey });
			}
		}

		const parents = await this.fetchMessagesByKey(space, parentKeys);

		const movedParents = await this.movedParents(
			space,
			parentKeys.filter((key) => !parents.has(messageRefKey(key.author, key.rkey))),
			sources,
		);

		for (const [key, row] of movedParents.rows) parents.set(key, row);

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
			this.actors.hydrate(authors),
			messageLabels(this.ctx.database, space, sources, subjects),
			this.fetchReactionsByTargets(space, subjects),
			this.spaceNames(forwardSpaces),
			this.ctx.linkEmbeds.resolve(
				[...linksByRow.values(), ...forwardLinksByRow.values()].flat(),
				options.embedWaitMs ?? DEFAULT_EMBED_WAIT_MS,
			),
		]);

		const communityRow = policy.community;

		const embedsOf = (uris: readonly string[] | undefined): LinkEmbedView[] | undefined => {
			const embeds: LinkEmbedView[] = [];

			for (const uri of uris ?? []) {
				const preview = previews.get(uri);

				if (preview) embeds.push(toLinkEmbedView(this.ctx, preview, uri));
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

		const emojiPolicy = customEmojiPolicy(communityRow?.customEmoji);

		const facetsFor = (facets: unknown) => {
			return filterCustomEmojiFacets(
				repairFacets(facets as social.colibri.beta.richtext.facet.Main[] | null),
				emojiPolicy,
				community,
			);
		};

		const withheld = (row: MessageRow): boolean => {
			const key = messageRefKey(row.author, row.rkey);
			const labelled = row.space === space ? hidden.has(key) : movedParents.hidden.has(key);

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
				attachments: this.attachmentViews(
					readingSpace,
					row.author,
					raw.attachments ?? null,
					viewer,
				),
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
					: this.deletedView(space, parentKey)
				: undefined;

			return {
				uri: asAtUri(spaceRecordUri(row.space, row.author, COLLECTIONS.message, row.rkey)),
				rkey: asRecordKey(row.rkey),
				placement: asTid(row.placement),
				channel: asSpaceRef(row.space),
				author: this.actors.resolveMessageAuthor(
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
				attachments: this.attachments(readingSpace, row, viewer),
				embeds: includeParent ? embedsOf(linksByRow.get(row)) : undefined,
				reactions: this.aggregateReactions(
					reactionsByTarget.get(messageRefKey(row.author, row.rkey)) ?? [],
					viewer,
				),
				labels: this.toLabelViews(labels.get(messageRefKey(row.author, row.rkey)) ?? []),
				suppressedEmbeds: (row.suppressedEmbeds as string[] | null)?.map(asUri) ?? undefined,
				legacy: row.fromLegacyRepo ? true : undefined,
			} as MessageView;
		};

		return page.filter((row) => !withheld(row)).map((row) => buildView(row, true));
	}

	async reactions(
		space: string,
		messageAuthor: string,
		messageRkey: string,
		viewer: string | null,
		options: { emoji?: string; limit: number; cursor?: string },
	): Promise<{ reactions: ReactionView[]; cursor?: string } | null> {
		const messages = this.ctx.database.tables.messages;

		const [message] = await this.ctx.database.db
			.select({ rkey: messages.rkey })
			.from(messages)
			.where(
				and(
					eq(messages.space, space),
					eq(messages.author, messageAuthor),
					eq(messages.rkey, messageRkey),
				),
			)
			.limit(1);

		if (!message) return null;

		const { sources, seesHidden } = await this.labelPolicy(space, viewer);

		if (!seesHidden && messageAuthor !== viewer) {
			const hidden = hiddenFrom(
				await messageLabels(this.ctx.database, space, sources, [
					{ author: messageAuthor, rkey: messageRkey },
				]),
			);

			if (hidden.has(messageRefKey(messageAuthor, messageRkey))) return null;
		}

		const table = this.ctx.database.tables.reactions;

		const rows = await this.ctx.database.db
			.select()
			.from(table)
			.where(
				and(
					eq(table.space, space),
					eq(table.targetAuthor, messageAuthor),
					eq(table.targetRkey, messageRkey),
					options.emoji ? eq(table.emoji, options.emoji) : undefined,
				),
			);

		const grouped = this.orderedReactions(rows, viewer);
		const after = options.cursor;
		const start = after ? grouped.findIndex((group) => group.position > after) : 0;
		const from = start === -1 ? grouped.length : start;
		const page = grouped.slice(from, from + options.limit);
		const cursor = from + options.limit < grouped.length ? page.at(-1)?.position : undefined;

		return { reactions: page.map(({ view }) => view), cursor };
	}

	async hasUnreadMessages(
		space: string,
		did: string,
		sources: readonly string[],
		cursor?: string,
	): Promise<boolean> {
		if (await this.hasUnreadMovedIn(space, did, sources, cursor)) return true;

		const table = this.ctx.database.tables.messages;
		const gone = await movedOutOf(this.ctx.database, space, sources);
		const batch = 100;
		let after = cursor;

		for (;;) {
			const rows = await this.ctx.database.db
				.select({ author: table.author, rkey: table.rkey, placement: table.placement })
				.from(table)
				.where(
					after
						? and(eq(table.space, space), ne(table.author, did), gt(table.placement, after))
						: and(eq(table.space, space), ne(table.author, did)),
				)
				.orderBy(asc(table.placement))
				.limit(batch);

			if (rows.length === 0) return false;

			const hidden = hiddenFrom(await messageLabels(this.ctx.database, space, sources, rows));

			const unread = rows.some((row) => {
				const key = messageRefKey(row.author, row.rkey);

				return !hidden.has(key) && !gone.has(key);
			});

			if (unread) return true;
			if (rows.length < batch) return false;

			after = rows.at(-1)?.placement;
		}
	}

	private async hasUnreadMovedIn(
		space: string,
		did: string,
		sources: readonly string[],
		cursor: string | undefined,
	): Promise<boolean> {
		const arrived = await this.movedIn(space, sources);

		const fresh = arrived.rows.filter((row) => {
			const placement = arrived.placements.get(placementRefKey(row)) ?? row.placement;

			return row.author !== did && (cursor === undefined || placement > cursor);
		});

		const bySpace = new Map<string, MessageRow[]>();

		for (const row of fresh) bySpace.set(row.space, [...(bySpace.get(row.space) ?? []), row]);

		for (const [source, group] of bySpace) {
			const hidden = hiddenFrom(await messageLabels(this.ctx.database, source, sources, group));

			if (group.some((row) => !hidden.has(messageRefKey(row.author, row.rkey)))) return true;
		}

		return false;
	}

	async countUnreadMentions(
		space: string,
		did: string,
		sources: readonly string[],
		cursor?: string,
	): Promise<number> {
		const table = this.ctx.database.tables.notifications;

		const rows = await this.ctx.database.db
			.select({ messageAuthor: table.messageAuthor, messageRkey: table.messageRkey })
			.from(table)
			.where(
				cursor
					? and(
							eq(table.space, space),
							eq(table.recipient, did),
							inArray(table.kind, ["mention", "reply"]),
							gt(sql`coalesce(${table.messagePlacement}, ${table.messageRkey})`, cursor),
						)
					: and(
							eq(table.space, space),
							eq(table.recipient, did),
							inArray(table.kind, ["mention", "reply"]),
						),
			);

		if (rows.length === 0) return 0;

		const messages = this.ctx.database.tables.messages;

		const surviving = await this.ctx.database.db
			.select({ author: messages.author, rkey: messages.rkey })
			.from(messages)
			.where(inArray(messages.rkey, [...new Set(rows.map((row) => row.messageRkey))]));

		const present = new Set(surviving.map((row) => messageRefKey(row.author, row.rkey)));

		const subjects = rows
			.map((row) => ({ author: row.messageAuthor, rkey: row.messageRkey }))
			.filter((subject) => present.has(messageRefKey(subject.author, subject.rkey)));

		if (subjects.length === 0) return 0;

		const hidden = hiddenFrom(await messageLabels(this.ctx.database, space, sources, subjects));

		return subjects.filter((subject) => !hidden.has(messageRefKey(subject.author, subject.rkey)))
			.length;
	}

	async unreadStatus(
		did: string,
		options: { community?: string; limit?: number } = {},
	): Promise<UnreadStatus[]> {
		const limit = options.limit ?? 50;
		const channelsTable = this.ctx.database.tables.channels;
		const membersTable = this.ctx.database.tables.members;

		let communityDids: string[];

		if (options.community) {
			communityDids = [options.community];
		} else {
			const rows = await this.ctx.database.db
				.select({ community: membersTable.community })
				.from(membersTable)
				.where(eq(membersTable.did, did));

			communityDids = [...new Set(rows.map((row) => row.community))];
		}

		if (communityDids.length === 0) return [];

		const channelRows = await this.ctx.database.db
			.select()
			.from(channelsTable)
			.where(inArray(channelsTable.community, communityDids));

		if (channelRows.length === 0) return [];

		const authzByCommunity = new Map<string, ActorAuthz>();
		const audiencesByCommunity = new Map<string, Map<string, CategoryScope>>();
		const readable: ChannelRow[] = [];

		for (const row of channelRows) {
			let authz = authzByCommunity.get(row.community);

			if (!authz) {
				authz = await this.ctx.loader.authz(row.community, did);
				authzByCommunity.set(row.community, authz);
			}

			let audiences = audiencesByCommunity.get(row.community);

			if (!audiences) {
				audiences = await this.ctx.loader.categoryScopes(row.community);
				audiencesByCommunity.set(row.community, audiences);
			}

			const category = row.category ? audiences.get(row.category) : null;

			if (canRead(authz, toChannelState(row, category))) readable.push(row);
		}

		if (readable.length === 0) return [];

		const cursorTable = this.ctx.database.tables.readCursors;

		const cursorRows = await this.ctx.database.db
			.select()
			.from(cursorTable)
			.where(
				and(
					eq(cursorTable.did, did),
					inArray(
						cursorTable.channel,
						readable.map((row) => row.skey),
					),
				),
			);

		const cursorBySkey = new Map(cursorRows.map((row) => [row.channel, row.cursor]));

		const sourcesByCommunity = new Map<string, string[]>();

		for (const community of communityDids) {
			sourcesByCommunity.set(community, await this.labelSources(community));
		}

		const statuses: UnreadStatus[] = [];

		for (const row of readable.slice(0, limit)) {
			const cursor = cursorBySkey.get(row.skey);
			const sources = sourcesByCommunity.get(row.community) ?? [row.community];

			const [hasUnread, unreadMentions] = await Promise.all([
				this.hasUnreadMessages(row.space, did, sources, cursor),
				this.countUnreadMentions(row.space, did, sources, cursor),
			]);

			statuses.push({
				channel: asSpaceRef(row.space),
				hasUnread,
				unreadMentions,
				cursor: cursor ? asTid(cursor) : undefined,
			} as UnreadStatus);
		}

		return statuses;
	}
}
