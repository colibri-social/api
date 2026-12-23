import { anyOf } from "@colibri-social/appview-db";
import { and, eq } from "drizzle-orm";
import { isThreadMessage, plainMessageAudience } from "./audience.js";
import { inBatches } from "./batches.js";
import type { NotificationDeps } from "./deps.js";
import { nextId } from "./id.js";
import { expandRoleMentions, extractMentionedDids, extractMentionedRoles } from "./mentions.js";
import type { IndexedNotificationRow, IndexMessageInput, Recipient } from "./message-types.js";
import { claimMessage, claimPings } from "./ping-ledger.js";
import { viewersOf } from "./presence.js";
import { blockersOf, filterRecipients } from "./recipients.js";

export type { IndexedNotificationRow, IndexMessageInput } from "./message-types.js";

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
				anyOf(deps.tables.leftThreads.did, fresh),
			),
		);
};

const withPushDevice = async (
	deps: NotificationDeps,
	dids: readonly string[],
): Promise<Set<string>> => {
	if (dids.length === 0) return new Set();

	const rows = await deps.db
		.selectDistinct({ actor: deps.tables.pushSubscriptions.actor })
		.from(deps.tables.pushSubscriptions)
		.where(anyOf(deps.tables.pushSubscriptions.actor, dids));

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

	if (pinged.size > 0 && isThreadMessage(message)) {
		await deps.threadPinged?.(message.space, [...pinged]);
	}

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
		await inBatches(deps.db, stored, async (db, batch) => {
			await db.insert(deps.tables.notifications).values(batch).onConflictDoNothing();

			return [];
		});
	}

	return rows;
};
