import type { NotificationKind, NotificationLevel, Schema } from "@colibri-social/appview-db";
import { isThreadSpaceType, spaceTypeOf } from "@colibri-social/lexicons";
import {
	DEFAULT_NOTIFICATION_LEVEL,
	honoredLabelers,
	movedInto,
} from "@colibri-social/projections";
import { and, eq, inArray } from "drizzle-orm";
import type { NotificationDeps } from "./deps.js";
import { nextId } from "./id.js";
import { claimMessage, claimPings } from "./ping-ledger.js";
import { viewersOf } from "./presence.js";

export type IndexMessageInput = {
	space: string;
	community: string;
	author: string;
	rkey: string;
	placement?: string;
	facets: unknown[] | null;
	parentAuthor: string | null;
	parentRkey: string | null;
	edited?: boolean;
};

export type IndexedNotificationRow = Schema["notifications"]["$inferSelect"];

const FACET_MENTION_TYPE = "social.colibri.beta.richtext.facet#mention";
const FACET_ROLE_TYPE = "social.colibri.beta.richtext.facet#role";
export const MENTION_ROLES_PERMISSION = "mention.roles";

type FacetFeature = { $type?: unknown; did?: unknown; role?: unknown };
type Facet = { features?: FacetFeature[] };

const featuresOf = (raw: unknown): FacetFeature[] => {
	const facet = raw as Facet;

	return Array.isArray(facet?.features) ? facet.features : [];
};

export const extractMentionedDids = (facets: readonly unknown[]): string[] => {
	const out: string[] = [];
	const seen = new Set<string>();

	for (const facet of facets) {
		for (const feature of featuresOf(facet)) {
			if (feature.$type !== FACET_MENTION_TYPE || typeof feature.did !== "string") continue;
			if (seen.has(feature.did)) continue;

			seen.add(feature.did);
			out.push(feature.did);
		}
	}

	return out;
};

export const extractMentionedRoles = (facets: readonly unknown[]): string[] => {
	const out: string[] = [];
	const seen = new Set<string>();

	for (const facet of facets) {
		for (const feature of featuresOf(facet)) {
			if (feature.$type !== FACET_ROLE_TYPE || typeof feature.role !== "string") continue;
			if (seen.has(feature.role)) continue;

			seen.add(feature.role);
			out.push(feature.role);
		}
	}

	return out;
};

type Recipient = { did: string; kind: NotificationKind; mentionRole: string | null };

const loadMemberPermissions = async (
	deps: NotificationDeps,
	community: string,
	actor: string,
): Promise<Set<string>> => {
	const [memberRow] = await deps.db
		.select({ roles: deps.tables.members.roles })
		.from(deps.tables.members)
		.where(and(eq(deps.tables.members.community, community), eq(deps.tables.members.did, actor)))
		.limit(1);

	if (!memberRow || memberRow.roles.length === 0) return new Set();

	const roleRows = await deps.db
		.select({ permissions: deps.tables.roles.permissions })
		.from(deps.tables.roles)
		.where(
			and(
				eq(deps.tables.roles.community, community),
				inArray(deps.tables.roles.rkey, memberRow.roles),
			),
		);

	const permissions = new Set<string>();

	for (const role of roleRows) {
		for (const permission of role.permissions) permissions.add(permission);
	}

	return permissions;
};

const expandRoleMentions = async (
	deps: NotificationDeps,
	message: IndexMessageInput,
	roleKeys: readonly string[],
): Promise<Array<{ did: string; roleName: string }>> => {
	const roleRows = await deps.db
		.select()
		.from(deps.tables.roles)
		.where(
			and(
				eq(deps.tables.roles.community, message.community),
				inArray(deps.tables.roles.rkey, roleKeys),
			),
		);

	if (roleRows.length === 0) return [];

	const rolesByKey = new Map(roleRows.map((role) => [role.rkey, role]));

	let authorPermissions: Set<string> | null = null;

	const authorCanMentionAnyRole = async (): Promise<boolean> => {
		if (message.author === message.community) return true;

		authorPermissions ??= await loadMemberPermissions(deps, message.community, message.author);

		return authorPermissions.has(MENTION_ROLES_PERMISSION);
	};

	const authorizedRoles: Array<{ rkey: string; name: string }> = [];

	for (const roleKey of roleKeys) {
		const role = rolesByKey.get(roleKey);

		if (!role || role.isDefault) continue;
		if (!role.mentionable && !(await authorCanMentionAnyRole())) continue;

		authorizedRoles.push({ rkey: role.rkey, name: role.name });
	}

	if (authorizedRoles.length === 0) return [];

	const memberRows = await deps.db
		.select()
		.from(deps.tables.members)
		.where(eq(deps.tables.members.community, message.community));

	const out: Array<{ did: string; roleName: string }> = [];
	const seen = new Set<string>();

	for (const member of memberRows) {
		if (member.did === message.author || seen.has(member.did)) continue;

		const matched = authorizedRoles.find((role) => member.roles.includes(role.rkey));

		if (!matched) continue;

		seen.add(member.did);
		out.push({ did: member.did, roleName: matched.name });
	}

	return out;
};

const allMemberDids = async (deps: NotificationDeps, community: string): Promise<string[]> => {
	const rows = await deps.db
		.select({ did: deps.tables.members.did })
		.from(deps.tables.members)
		.where(eq(deps.tables.members.community, community));

	return rows.map((row) => row.did);
};

const isThreadMessage = (message: IndexMessageInput) => {
	return isThreadSpaceType(spaceTypeOf(message.space) ?? "");
};

const movedInAuthors = async (
	deps: NotificationDeps,
	space: string,
	community: string,
): Promise<{ did: string }[]> => {
	const sources = await honoredLabelers(deps, community);
	const moved = await movedInto(deps, space, sources);

	return moved.map((message) => ({ did: message.author }));
};

const threadAudienceDids = async (
	deps: NotificationDeps,
	space: string,
	community: string,
): Promise<string[]> => {
	const [followRows, posterRows, leftRows, movedRows] = await Promise.all([
		deps.db
			.select({ did: deps.tables.threadFollows.did })
			.from(deps.tables.threadFollows)
			.where(eq(deps.tables.threadFollows.space, space)),
		deps.db
			.selectDistinct({ did: deps.tables.messages.author })
			.from(deps.tables.messages)
			.where(eq(deps.tables.messages.space, space)),
		deps.db
			.select({ did: deps.tables.leftThreads.did })
			.from(deps.tables.leftThreads)
			.where(eq(deps.tables.leftThreads.space, space)),
		movedInAuthors(deps, space, community),
	]);

	const left = new Set(leftRows.map((row) => row.did));
	const stayingPosters = [...posterRows, ...movedRows].filter((row) => !left.has(row.did));

	return [...new Set([...followRows, ...stayingPosters].map((row) => row.did))];
};

const plainMessageAudience = (deps: NotificationDeps, message: IndexMessageInput) => {
	return isThreadMessage(message)
		? threadAudienceDids(deps, message.space, message.community)
		: allMemberDids(deps, message.community);
};

const blockersOf = async (
	deps: NotificationDeps,
	dids: readonly string[],
	author: string,
): Promise<Set<string>> => {
	if (dids.length === 0) return new Set();

	const rows = await deps.db
		.select({ did: deps.tables.blocks.did })
		.from(deps.tables.blocks)
		.where(and(inArray(deps.tables.blocks.did, [...dids]), eq(deps.tables.blocks.subject, author)));

	return new Set(rows.map((row) => row.did));
};

const rejoinPingedThread = async (
	deps: NotificationDeps,
	message: IndexMessageInput,
	pinged: readonly string[],
): Promise<void> => {
	if (pinged.length === 0 || !isThreadMessage(message)) return;

	const notifiedRows = await deps.db
		.select({ recipient: deps.tables.notifications.recipient })
		.from(deps.tables.notifications)
		.where(
			and(
				eq(deps.tables.notifications.space, message.space),
				eq(deps.tables.notifications.messageAuthor, message.author),
				eq(deps.tables.notifications.messageRkey, message.rkey),
			),
		);

	const notified = new Set(notifiedRows.map((row) => row.recipient));
	const blockers = await blockersOf(deps, pinged, message.author);
	const fresh = pinged.filter((did) => !notified.has(did) && !blockers.has(did));

	if (fresh.length === 0) return;

	await deps.db
		.delete(deps.tables.leftThreads)
		.where(
			and(
				eq(deps.tables.leftThreads.space, message.space),
				inArray(deps.tables.leftThreads.did, fresh),
			),
		);
};

const filterRecipients = async (
	deps: NotificationDeps,
	message: IndexMessageInput,
	recipients: readonly Recipient[],
): Promise<Recipient[]> => {
	if (recipients.length === 0) return [];

	const dids = recipients.map((recipient) => recipient.did);

	const memberRows = await deps.db
		.select({ did: deps.tables.members.did })
		.from(deps.tables.members)
		.where(
			and(
				eq(deps.tables.members.community, message.community),
				inArray(deps.tables.members.did, dids),
			),
		);

	const memberDids = new Set(memberRows.map((row) => row.did));

	const muteRows = await deps.db
		.select({ did: deps.tables.mutes.did })
		.from(deps.tables.mutes)
		.where(
			and(
				inArray(deps.tables.mutes.did, dids),
				inArray(deps.tables.mutes.subject, [message.author, message.community, message.space]),
			),
		);

	const mutedDids = new Set(muteRows.map((row) => row.did));
	const blockers = await blockersOf(deps, dids, message.author);

	const settingsRows = await deps.db
		.select({
			did: deps.tables.actorSettings.did,
			level: deps.tables.actorSettings.notificationLevel,
		})
		.from(deps.tables.actorSettings)
		.where(inArray(deps.tables.actorSettings.did, dids));

	const spaceLevelRows = await deps.db
		.select({
			did: deps.tables.spaceNotifications.did,
			level: deps.tables.spaceNotifications.level,
		})
		.from(deps.tables.spaceNotifications)
		.where(
			and(
				inArray(deps.tables.spaceNotifications.did, dids),
				eq(deps.tables.spaceNotifications.community, message.community),
			),
		);

	const levels = new Map<string, NotificationLevel>(
		settingsRows.map((row) => [row.did, row.level]),
	);

	for (const row of spaceLevelRows) levels.set(row.did, row.level);

	const alreadyNotifiedRows = await deps.db
		.select({ recipient: deps.tables.notifications.recipient })
		.from(deps.tables.notifications)
		.where(
			and(
				eq(deps.tables.notifications.space, message.space),
				eq(deps.tables.notifications.messageAuthor, message.author),
				eq(deps.tables.notifications.messageRkey, message.rkey),
			),
		);

	const alreadyNotified = new Set(alreadyNotifiedRows.map((row) => row.recipient));

	const eligible = recipients.filter((recipient) => {
		if (!memberDids.has(recipient.did)) return false;
		if (mutedDids.has(recipient.did)) return false;
		if (blockers.has(recipient.did)) return false;

		const level = levels.get(recipient.did) ?? DEFAULT_NOTIFICATION_LEVEL;

		if (level === "nothing") return false;
		if (recipient.kind === "message" && level === "mentionsAndReplies") return false;
		if (alreadyNotified.has(recipient.did)) return false;

		return true;
	});

	const readable: Recipient[] = [];

	for (const recipient of eligible) {
		if (await deps.mayRead(message.space, recipient.did)) readable.push(recipient);
	}

	return readable;
};

const withPushDevice = async (
	deps: NotificationDeps,
	dids: readonly string[],
): Promise<Set<string>> => {
	if (dids.length === 0) return new Set();

	const rows = await deps.db
		.selectDistinct({ actor: deps.tables.pushSubscriptions.actor })
		.from(deps.tables.pushSubscriptions)
		.where(inArray(deps.tables.pushSubscriptions.actor, [...dids]));

	return new Set(rows.map((row) => row.actor));
};

const rowsToStore = async (
	deps: NotificationDeps,
	rows: readonly IndexedNotificationRow[],
): Promise<IndexedNotificationRow[]> => {
	const plain = rows.filter((row) => row.kind === "message");
	const recipients = plain.map((row) => row.recipient);

	const [devices, elsewhere] = await Promise.all([
		withPushDevice(deps, recipients),
		deps.usesOtherAppviews?.(recipients) ?? new Set<string>(),
	]);

	return rows.filter(
		(row) => row.kind !== "message" || devices.has(row.recipient) || elsewhere.has(row.recipient),
	);
};

export const indexMessage = async (
	deps: NotificationDeps,
	message: IndexMessageInput,
): Promise<IndexedNotificationRow[]> => {
	const firstSighting = await claimMessage(deps, message);
	const recipients = new Map<string, Recipient>();
	const facets = message.facets ?? [];

	for (const did of extractMentionedDids(facets)) {
		if (did === message.author || recipients.has(did)) continue;

		recipients.set(did, { did, kind: "mention", mentionRole: null });
	}

	const roleKeys = extractMentionedRoles(facets);

	if (roleKeys.length > 0) {
		for (const { did, roleName } of await expandRoleMentions(deps, message, roleKeys)) {
			if (recipients.has(did)) continue;

			recipients.set(did, { did, kind: "mention", mentionRole: roleName });
		}
	}

	if (
		message.parentAuthor &&
		message.parentAuthor !== message.author &&
		!recipients.has(message.parentAuthor)
	) {
		recipients.set(message.parentAuthor, {
			did: message.parentAuthor,
			kind: "reply",
			mentionRole: null,
		});
	}

	if (firstSighting && !message.edited) {
		for (const did of await plainMessageAudience(deps, message)) {
			if (did === message.author || recipients.has(did)) continue;

			recipients.set(did, { did, kind: "message", mentionRole: null });
		}
	}

	if (recipients.size === 0) return [];

	const eligible = await filterRecipients(deps, message, [...recipients.values()]);

	if (eligible.length === 0) return [];

	const pinged = await claimPings(
		deps,
		message,
		eligible.filter((recipient) => recipient.kind !== "message").map((recipient) => recipient.did),
	);

	await rejoinPingedThread(deps, message, [...pinged]);

	const watching = await viewersOf(
		deps,
		eligible.map((recipient) => recipient.did),
		message.space,
	);

	const filtered = eligible.filter(
		(recipient) =>
			(recipient.kind === "message" || pinged.has(recipient.did)) && !watching.has(recipient.did),
	);

	if (filtered.length === 0) return [];

	const now = deps.now();

	const rows: IndexedNotificationRow[] = filtered.map((recipient) => ({
		id: nextId(),
		recipient: recipient.did,
		kind: recipient.kind,
		community: message.community,
		space: message.space,
		author: message.author,
		messageAuthor: message.author,
		messageRkey: message.rkey,
		messagePlacement: message.placement ?? message.rkey,
		mentionRole: recipient.mentionRole,
		originAppview: null,
		view: null,
		indexedAt: now,
		seenAt: null,
	}));

	const stored = await rowsToStore(deps, rows);

	if (stored.length > 0) {
		await deps.db.insert(deps.tables.notifications).values(stored).onConflictDoNothing();
	}

	return rows;
};
