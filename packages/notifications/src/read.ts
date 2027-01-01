import { anyOf, type Schema } from "@colibri-social/appview-db";
import type { social } from "@colibri-social/lexicons";
import {
	asAtUri,
	asDatetime,
	asDatetimeOrUndefined,
	asDid,
	asHandle,
	asRecordKey,
	asSpaceRef,
	COLLECTIONS,
	isThreadSpaceType,
	spaceTypeOf,
} from "@colibri-social/lexicons";
import {
	type CurrentLabel,
	hiddenFrom,
	honoredLabelers,
	messageLabelsMany,
	messageRefKey,
	movedDestinationsMany,
	type SpaceSubjects,
} from "@colibri-social/projections";
import { spaceRecordUri } from "@colibri-social/space";
import {
	and,
	desc,
	eq,
	gt,
	gte,
	inArray,
	isNull,
	lt,
	lte,
	ne,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { NotificationDeps } from "./deps.js";

export type NotificationRow = Schema["notifications"]["$inferSelect"];
export type MessageRow = Schema["messages"]["$inferSelect"];

export type MarkedSeen = { unread: number; rows: NotificationRow[] };

export type ProfileView = social.colibri.beta.actor.defs.ProfileView;
export type NotificationView = social.colibri.beta.notification.defs.NotificationView;
export type MessageView = social.colibri.beta.channel.defs.MessageView;
export type Facet = social.colibri.beta.richtext.facet.Main;

export type ActorHydrator = (dids: string[]) => Promise<Map<string, ProfileView>>;

export type MessageAuthorResolver = (
	message: MessageRow,
	profile: ProfileView,
	recipient: string,
) => ProfileView;

export type NotificationAuthors = {
	hydrate: ActorHydrator;
	resolveMessageAuthor?: MessageAuthorResolver;
};

export type LabelView = social.colibri.beta.community.defs.LabelView;
export type ForwardView = social.colibri.beta.channel.defs.ForwardView;

type RawForward = {
	source?: { space?: string; did?: string; rkey?: string; cid?: string };
	createdAt?: string;
	text?: string;
	facets?: unknown[];
};

type SpaceGroup = {
	community: string;
	subjects: { author: string; rkey: string }[];
};

export type LabelIndex = Map<string, Map<string, CurrentLabel[]>>;

type SuppressedRows = { rows: NotificationRow[]; labels: LabelIndex };

const KEY_SEP = "\u0000";

const messageKey = (space: string, author: string, rkey: string): string => {
	return `${space}${KEY_SEP}${author}${KEY_SEP}${rkey}`;
};

const groupBySpace = (rows: readonly NotificationRow[]): Map<string, SpaceGroup> => {
	const groups = new Map<string, SpaceGroup>();

	for (const row of rows) {
		const group = groups.get(row.space) ?? {
			community: row.community,
			subjects: [],
		};

		group.subjects.push({ author: row.messageAuthor, rkey: row.messageRkey });
		groups.set(row.space, group);
	}

	return groups;
};

const sourcesFor = (deps: NotificationDeps, community: string): Promise<string[]> => {
	return deps.labelSources ? deps.labelSources(community) : honoredLabelers(deps, community);
};

const spacesByCommunity = (groups: Map<string, SpaceGroup>): Map<string, SpaceSubjects[]> => {
	const byCommunity = new Map<string, SpaceSubjects[]>();

	for (const [space, group] of groups) {
		const held = byCommunity.get(group.community) ?? [];

		held.push({ space, subjects: group.subjects });
		byCommunity.set(group.community, held);
	}

	return byCommunity;
};

const labelsBySpace = async (
	deps: NotificationDeps,
	rows: readonly NotificationRow[],
): Promise<LabelIndex> => {
	const bySpace: LabelIndex = new Map();

	await Promise.all(
		[...spacesByCommunity(groupBySpace(rows))].map(async ([community, groups]) => {
			const sources = await sourcesFor(deps, community);

			for (const [space, labels] of await messageLabelsMany(deps, groups, sources)) {
				bySpace.set(space, labels);
			}
		}),
	);

	return bySpace;
};

const withoutWithheld = (
	rows: readonly NotificationRow[],
	labels: LabelIndex,
): NotificationRow[] => {
	return rows.filter((row) => {
		const hidden = hiddenFrom(labels.get(row.space) ?? new Map());

		return !hidden.has(messageRefKey(row.messageAuthor, row.messageRkey));
	});
};

const withoutUnreadable = async (
	deps: NotificationDeps,
	rows: readonly NotificationRow[],
): Promise<NotificationRow[]> => {
	const keyOf = (row: NotificationRow) => {
		return `${row.space} ${row.recipient}`;
	};

	const distinct = new Map(rows.map((row) => [keyOf(row), row]));

	const decided = new Map(
		await Promise.all(
			[...distinct].map(
				async ([key, row]) => [key, await deps.mayRead(row.space, row.recipient)] as const,
			),
		),
	);

	return rows.filter((row) => decided.get(keyOf(row)) === true);
};

const withoutBlocked = async (
	deps: NotificationDeps,
	rows: readonly NotificationRow[],
): Promise<NotificationRow[]> => {
	const recipients = [...new Set(rows.map((row) => row.recipient))];
	const authors = [...new Set(rows.flatMap((row) => [row.author, row.messageAuthor]))];

	const blockRows = await deps.db
		.select({
			did: deps.tables.blocks.did,
			subject: deps.tables.blocks.subject,
		})
		.from(deps.tables.blocks)
		.where(
			and(anyOf(deps.tables.blocks.did, recipients), anyOf(deps.tables.blocks.subject, authors)),
		);

	if (blockRows.length === 0) return [...rows];

	const blocked = new Set(blockRows.map((row) => `${row.did} ${row.subject}`));

	return rows.filter(
		(row) =>
			!blocked.has(`${row.recipient} ${row.author}`) &&
			!blocked.has(`${row.recipient} ${row.messageAuthor}`),
	);
};

const withoutDeleted = async (
	deps: NotificationDeps,
	rows: readonly NotificationRow[],
): Promise<NotificationRow[]> => {
	const local = rows.filter((row) => !row.originAppview);

	if (local.length === 0) return [...rows];

	const { messages } = deps.tables;

	const found = await deps.db
		.select({ space: messages.space, author: messages.author, rkey: messages.rkey })
		.from(messages)
		.where(
			and(
				anyOf(messages.space, [...new Set(local.map((row) => row.space))]),
				anyOf(messages.author, [...new Set(local.map((row) => row.messageAuthor))]),
				anyOf(messages.rkey, [...new Set(local.map((row) => row.messageRkey))]),
			),
		);

	const present = new Set(found.map((row) => messageKey(row.space, row.author, row.rkey)));

	return rows.filter(
		(row) =>
			row.originAppview || present.has(messageKey(row.space, row.messageAuthor, row.messageRkey)),
	);
};

const suppress = async (
	deps: NotificationDeps,
	rows: readonly NotificationRow[],
): Promise<SuppressedRows> => {
	if (rows.length === 0) return { rows: [], labels: new Map() };

	const unblocked = await withoutBlocked(deps, rows);

	if (unblocked.length === 0) return { rows: [], labels: new Map() };

	const existing = await withoutDeleted(deps, unblocked);

	if (existing.length === 0) return { rows: [], labels: new Map() };

	const visible = await withoutUnreadable(deps, existing);

	if (visible.length === 0) return { rows: [], labels: new Map() };

	const labels = await labelsBySpace(deps, visible);

	return { rows: withoutWithheld(visible, labels), labels };
};

const dropWithheld = async (
	deps: NotificationDeps,
	rows: readonly NotificationRow[],
): Promise<NotificationRow[]> => {
	return (await suppress(deps, rows)).rows;
};

const UNREAD_KINDS = ["mention", "reply"] as const;

export type ListNotificationsOptions = { limit?: number; cursor?: string };

export type ListNotificationsResult = {
	notifications: NotificationRow[];
	labels: LabelIndex;
	cursor?: string;
};

const clampLimit = (limit: number | undefined, fallback: number, max: number): number => {
	return Math.min(Math.max(limit ?? fallback, 1), max);
};

export const clearedAtFor = async (
	deps: NotificationDeps,
	recipient: string,
): Promise<string | undefined> => {
	const [row] = await deps.db
		.select({ clearedAt: deps.tables.notificationClears.clearedAt })
		.from(deps.tables.notificationClears)
		.where(eq(deps.tables.notificationClears.did, recipient))
		.limit(1);

	return row?.clearedAt;
};

const afterClear = async (deps: NotificationDeps, recipient: string): Promise<SQL | undefined> => {
	const clearedAt = await clearedAtFor(deps, recipient);

	return clearedAt ? gt(deps.tables.notifications.indexedAt, clearedAt) : undefined;
};

export const listNotifications = async (
	deps: NotificationDeps,
	recipient: string,
	options: ListNotificationsOptions = {},
): Promise<ListNotificationsResult> => {
	const limit = clampLimit(options.limit, 50, 100);

	const conditions = [
		eq(deps.tables.notifications.recipient, recipient),
		ne(deps.tables.notifications.kind, "message"),
		await afterClear(deps, recipient),
	];

	if (options.cursor) conditions.push(lt(deps.tables.notifications.id, options.cursor));

	const rows = await deps.db
		.select()
		.from(deps.tables.notifications)
		.where(and(...conditions))
		.orderBy(desc(deps.tables.notifications.id))
		.limit(limit + 1);

	const hasMore = rows.length > limit;
	const page = hasMore ? rows.slice(0, limit) : rows;
	const last = page.at(-1);

	const suppressed = await suppress(deps, page);

	return {
		notifications: suppressed.rows,
		labels: suppressed.labels,
		cursor: hasMore && last ? last.id : undefined,
	};
};

export const unreadCount = async (deps: NotificationDeps, recipient: string): Promise<number> => {
	const rows = await deps.db
		.select()
		.from(deps.tables.notifications)
		.where(
			and(
				eq(deps.tables.notifications.recipient, recipient),
				isNull(deps.tables.notifications.seenAt),
				inArray(deps.tables.notifications.kind, [...UNREAD_KINDS]),
				await afterClear(deps, recipient),
			),
		);

	const visible = await dropWithheld(deps, rows);

	return visible.length;
};

export const badgeCount = async (deps: NotificationDeps, recipient: string): Promise<number> => {
	const rows = await deps.db
		.select()
		.from(deps.tables.notifications)
		.where(
			and(
				eq(deps.tables.notifications.recipient, recipient),
				isNull(deps.tables.notifications.seenAt),
				inArray(deps.tables.notifications.kind, [...UNREAD_KINDS]),
				await afterClear(deps, recipient),
			),
		);

	if (rows.length === 0) return 0;

	const communities = [...new Set(rows.map((row) => row.community))];

	const muted = await deps.db
		.select({ subject: deps.tables.mutes.subject })
		.from(deps.tables.mutes)
		.where(
			and(eq(deps.tables.mutes.did, recipient), inArray(deps.tables.mutes.subject, communities)),
		);

	const mutedCommunities = new Set(muted.map((row) => row.subject));
	const unmuted = rows.filter((row) => !mutedCommunities.has(row.community));

	return (await dropWithheld(deps, unmuted)).length;
};

const placementOf = (deps: NotificationDeps) => {
	const table = deps.tables.notifications;

	return sql<string>`coalesce(${table.messagePlacement}, ${table.messageRkey})`;
};

export const markSeenInSpaceThrough = async (
	deps: NotificationDeps,
	recipient: string,
	space: string,
	through: string,
	seenAt: string,
): Promise<NotificationRow[]> => {
	const condition = and(
		eq(deps.tables.notifications.recipient, recipient),
		eq(deps.tables.notifications.space, space),
		isNull(deps.tables.notifications.seenAt),
		lte(placementOf(deps), through),
	);

	const rows = await deps.db.select().from(deps.tables.notifications).where(condition);

	if (rows.length === 0) return [];

	await deps.db.update(deps.tables.notifications).set({ seenAt }).where(condition);

	return rows;
};

export const hasNotificationsThrough = async (
	deps: NotificationDeps,
	recipient: string,
	space: string,
	through: string,
	since: string,
): Promise<boolean> => {
	const [row] = await deps.db
		.select({ id: deps.tables.notifications.id })
		.from(deps.tables.notifications)
		.where(
			and(
				eq(deps.tables.notifications.recipient, recipient),
				eq(deps.tables.notifications.space, space),
				lte(placementOf(deps), through),
				gte(deps.tables.notifications.indexedAt, since),
			),
		)
		.limit(1);

	return Boolean(row);
};

export const notificationsForMessage = async (
	deps: NotificationDeps,
	space: string,
	messageAuthor: string,
	messageRkey: string,
): Promise<NotificationRow[]> => {
	return deps.db
		.select()
		.from(deps.tables.notifications)
		.where(
			and(
				eq(deps.tables.notifications.space, space),
				eq(deps.tables.notifications.messageAuthor, messageAuthor),
				eq(deps.tables.notifications.messageRkey, messageRkey),
			),
		);
};

export const removeNotificationsForMessage = async (
	deps: NotificationDeps,
	space: string,
	messageAuthor: string,
	messageRkey: string,
): Promise<NotificationRow[]> => {
	return deps.db
		.delete(deps.tables.notifications)
		.where(
			and(
				eq(deps.tables.notifications.space, space),
				eq(deps.tables.notifications.messageAuthor, messageAuthor),
				eq(deps.tables.notifications.messageRkey, messageRkey),
			),
		)
		.returning();
};

export const unseenForChannelPage = async (
	deps: NotificationDeps,
	recipient: string,
	channel: string,
	limit = 50,
): Promise<SuppressedRows> => {
	const rows = await deps.db
		.select()
		.from(deps.tables.notifications)
		.where(
			and(
				eq(deps.tables.notifications.recipient, recipient),
				eq(deps.tables.notifications.space, channel),
				isNull(deps.tables.notifications.seenAt),
				await afterClear(deps, recipient),
			),
		)
		.orderBy(desc(deps.tables.notifications.id))
		.limit(clampLimit(limit, 50, 100));

	return suppress(deps, rows);
};

export const unseenForChannel = async (
	deps: NotificationDeps,
	recipient: string,
	channel: string,
	limit = 50,
): Promise<NotificationRow[]> => {
	return (await unseenForChannelPage(deps, recipient, channel, limit)).rows;
};

export const markSeen = async (
	deps: NotificationDeps,
	recipient: string,
	seenAt: string,
): Promise<number> => {
	await deps.db
		.update(deps.tables.notifications)
		.set({ seenAt })
		.where(
			and(
				eq(deps.tables.notifications.recipient, recipient),
				isNull(deps.tables.notifications.seenAt),
				lte(deps.tables.notifications.indexedAt, seenAt),
			),
		);

	return unreadCount(deps, recipient);
};

export type ClearResult = { clearedAt: string; unread: number };

export const clearNotifications = async (
	deps: NotificationDeps,
	recipient: string,
	requestedAt: string,
): Promise<ClearResult> => {
	const now = deps.now();
	const requested = new Date(requestedAt).toISOString();
	const previous = await clearedAtFor(deps, recipient);
	const capped = requested > now ? now : requested;
	const clearedAt = previous && previous > capped ? previous : capped;

	await deps.db
		.insert(deps.tables.notificationClears)
		.values({ did: recipient, clearedAt })
		.onConflictDoUpdate({
			target: deps.tables.notificationClears.did,
			set: { clearedAt },
		});

	await deps.db
		.update(deps.tables.notifications)
		.set({ seenAt: clearedAt })
		.where(
			and(
				eq(deps.tables.notifications.recipient, recipient),
				isNull(deps.tables.notifications.seenAt),
				lte(deps.tables.notifications.indexedAt, clearedAt),
			),
		);

	return { clearedAt, unread: await unreadCount(deps, recipient) };
};

export const markSeenForMessage = async (
	deps: NotificationDeps,
	recipient: string,
	messageAuthor: string,
	messageRkey: string,
	seenAt: string,
): Promise<MarkedSeen> => {
	const condition = and(
		eq(deps.tables.notifications.recipient, recipient),
		eq(deps.tables.notifications.messageAuthor, messageAuthor),
		eq(deps.tables.notifications.messageRkey, messageRkey),
		isNull(deps.tables.notifications.seenAt),
	);

	const rows = await deps.db.select().from(deps.tables.notifications).where(condition);

	if (rows.length > 0) {
		await deps.db.update(deps.tables.notifications).set({ seenAt }).where(condition);
	}

	return { unread: await unreadCount(deps, recipient), rows };
};

const fallbackProfile = (did: string): ProfileView => {
	return {
		did: asDid(did),
		handle: asHandle("handle.invalid"),
		displayName: did,
		isBot: false,
		syncBluesky: false,
	};
};

const loadMessages = async (
	deps: NotificationDeps,
	rows: readonly NotificationRow[],
): Promise<Map<string, MessageRow>> => {
	const keys = new Map<string, { space: string; author: string; rkey: string }>();

	for (const row of rows) {
		const key = messageKey(row.space, row.messageAuthor, row.messageRkey);

		keys.set(key, {
			space: row.space,
			author: row.messageAuthor,
			rkey: row.messageRkey,
		});
	}

	const byKey = new Map<string, MessageRow>();

	if (keys.size === 0) return byKey;

	const found = await deps.db
		.select()
		.from(deps.tables.messages)
		.where(
			or(
				...[...keys.values()].map((ref) =>
					and(
						eq(deps.tables.messages.space, ref.space),
						eq(deps.tables.messages.author, ref.author),
						eq(deps.tables.messages.rkey, ref.rkey),
					),
				),
			),
		);

	for (const row of found) byKey.set(messageKey(row.space, row.author, row.rkey), row);

	return byKey;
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

const toForwardView = (row: MessageRow): ForwardView | undefined => {
	const raw = row.forward as RawForward | null;
	const source = raw?.source;

	if (!raw || !source?.space || !source.did || !source.rkey) return undefined;

	return {
		source: {
			space: asSpaceRef(source.space),
			did: asDid(source.did),
			rkey: asRecordKey(source.rkey),
			cid: source.cid,
		},
		createdAt: asDatetime(raw.createdAt ?? row.createdAt),
		text: raw.text ?? "",
		facets: (raw.facets as Facet[] | undefined) ?? undefined,
		attachments: [],
	} as ForwardView;
};

const toMessageView = (
	row: MessageRow,
	author: ProfileView,
	labels: readonly CurrentLabel[],
): MessageView => {
	return {
		uri: asAtUri(spaceRecordUri(row.space, row.author, COLLECTIONS.message, row.rkey)),
		rkey: asRecordKey(row.rkey),
		channel: asSpaceRef(row.space),
		author,
		text: row.text,
		facets: (row.facets as Facet[] | null) ?? undefined,
		createdAt: asDatetime(row.createdAt),
		updatedAt: asDatetimeOrUndefined(row.updatedAt),
		forward: toForwardView(row),
		attachments: [],
		reactions: [],
		labels: toLabelViews(labels),
	};
};

type ThreadParent = { channel: string; name: string };

const parentChannels = async (
	deps: NotificationDeps,
	spaces: readonly string[],
): Promise<Map<string, ThreadParent>> => {
	const threads = [...new Set(spaces)].filter((space) =>
		isThreadSpaceType(spaceTypeOf(space) ?? ""),
	);

	if (threads.length === 0) return new Map();

	const rows = await deps.db
		.select({
			space: deps.tables.threads.space,
			channel: deps.tables.threads.channel,
			name: deps.tables.threads.name,
		})
		.from(deps.tables.threads)
		.where(inArray(deps.tables.threads.space, threads));

	return new Map(rows.map((row) => [row.space, { channel: row.channel, name: row.name }]));
};

const movedPlaces = async (
	deps: NotificationDeps,
	rows: readonly NotificationRow[],
): Promise<Map<string, string>> => {
	const spacesOf = new Map<string, Set<string>>();

	for (const row of rows) {
		const held = spacesOf.get(row.community) ?? new Set<string>();

		held.add(row.space);
		spacesOf.set(row.community, held);
	}

	const places = new Map<string, string>();

	await Promise.all(
		[...spacesOf].map(async ([community, spaces]) => {
			const bySpace = await movedDestinationsMany(deps, [...spaces], [community]);

			for (const [space, destinations] of bySpace) {
				for (const [ref, destination] of destinations) {
					places.set(`${space}${KEY_SEP}${ref}`, destination);
				}
			}
		}),
	);

	return places;
};

const placeOf = (places: Map<string, string>, row: NotificationRow): string => {
	return (
		places.get(`${row.space}${KEY_SEP}${messageRefKey(row.messageAuthor, row.messageRkey)}`) ??
		row.space
	);
};

const deliveredView = (row: NotificationRow): NotificationView | undefined => {
	if (!row.originAppview || !row.view) return undefined;

	return {
		...(row.view as unknown as NotificationView),
		id: row.id,
		indexedAt: asDatetime(row.indexedAt),
		seenAt: asDatetimeOrUndefined(row.seenAt),
	};
};

export const hydrateNotifications = async (
	deps: NotificationDeps,
	rows: readonly NotificationRow[],
	authors: NotificationAuthors,
	known?: LabelIndex,
): Promise<NotificationView[]> => {
	if (rows.length === 0) return [];

	if (rows.some((row) => row.originAppview)) {
		const local = await hydrateNotifications(
			deps,
			rows.filter((row) => !row.originAppview),
			authors,
			known,
		);

		const delivered = await withoutBlocked(
			deps,
			rows.filter((row) => row.originAppview),
		);

		const deliveredIds = new Set(delivered.map((row) => row.id));
		const byId = new Map(local.map((view) => [view.id, view]));

		return rows.flatMap((row) => {
			const view = deliveredIds.has(row.id) ? deliveredView(row) : byId.get(row.id);

			return view ? [view] : [];
		});
	}

	const suppressed = known ? { rows: [...rows], labels: known } : await suppress(deps, rows);
	const servable = suppressed.rows;
	const labels = suppressed.labels;

	if (servable.length === 0) return [];

	const authorDids = [...new Set(servable.map((row) => row.author))];

	const [profiles, messages, places] = await Promise.all([
		authors.hydrate(authorDids),
		loadMessages(deps, servable),
		movedPlaces(deps, servable),
	]);

	const channels = await parentChannels(
		deps,
		servable.map((row) => placeOf(places, row)),
	);

	return servable.map((row) => {
		const profile = profiles.get(row.author) ?? fallbackProfile(row.author);
		const messageRow = messages.get(messageKey(row.space, row.messageAuthor, row.messageRkey));

		const author =
			messageRow && messageRow.author === row.author && authors.resolveMessageAuthor
				? authors.resolveMessageAuthor(messageRow, profile, row.recipient)
				: profile;

		const messageLabelsForRow =
			labels.get(row.space)?.get(messageRefKey(row.messageAuthor, row.messageRkey)) ?? [];

		const place = placeOf(places, row);
		const parent = channels.get(place);

		return {
			id: row.id,
			kind: row.kind,
			author,
			channel: asSpaceRef(parent?.channel ?? place),
			thread: parent ? asSpaceRef(place) : undefined,
			threadName: parent?.name,
			community: asDid(row.community),
			message: messageRow ? toMessageView(messageRow, author, messageLabelsForRow) : undefined,
			mentionRole: row.mentionRole ?? undefined,
			indexedAt: asDatetime(row.indexedAt),
			seenAt: asDatetimeOrUndefined(row.seenAt),
		};
	});
};
