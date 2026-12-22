import { anyOf, type NotificationLevel } from "@colibri-social/appview-db";
import { DEFAULT_NOTIFICATION_LEVEL } from "@colibri-social/projections";
import { and, eq, inArray } from "drizzle-orm";
import type { NotificationDeps } from "./deps.js";
import type { IndexMessageInput, Recipient } from "./message-types.js";

export const blockersOf = async (
	deps: NotificationDeps,
	dids: readonly string[],
	author: string,
): Promise<Set<string>> => {
	if (dids.length === 0) return new Set();

	const rows = await deps.db
		.select({ did: deps.tables.blocks.did })
		.from(deps.tables.blocks)
		.where(and(anyOf(deps.tables.blocks.did, dids), eq(deps.tables.blocks.subject, author)));

	return new Set(rows.map((row) => row.did));
};

export const filterRecipients = async (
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
				anyOf(deps.tables.members.did, dids),
			),
		);

	const memberDids = new Set(memberRows.map((row) => row.did));

	const muteRows = await deps.db
		.select({ did: deps.tables.mutes.did })
		.from(deps.tables.mutes)
		.where(
			and(
				anyOf(deps.tables.mutes.did, dids),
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
		.where(anyOf(deps.tables.actorSettings.did, dids));

	const spaceLevelRows = await deps.db
		.select({
			did: deps.tables.spaceNotifications.did,
			level: deps.tables.spaceNotifications.level,
		})
		.from(deps.tables.spaceNotifications)
		.where(
			and(
				anyOf(deps.tables.spaceNotifications.did, dids),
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
