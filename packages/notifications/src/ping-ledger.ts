import { inBatches } from "./batches.js";
import type { NotificationDeps } from "./deps.js";

export type LedgerMessage = {
	space: string;
	community: string;
	author: string;
	rkey: string;
};

export const claimMessage = async (
	deps: NotificationDeps,
	message: LedgerMessage,
): Promise<boolean> => {
	const claimed = await deps.db
		.insert(deps.tables.notifiedMessages)
		.values({
			space: message.space,
			author: message.author,
			rkey: message.rkey,
			community: message.community,
			indexedAt: deps.now(),
		})
		.onConflictDoNothing()
		.returning({ rkey: deps.tables.notifiedMessages.rkey });

	return claimed.length > 0;
};

export const claimPings = async (
	deps: NotificationDeps,
	message: LedgerMessage,
	recipients: readonly string[],
): Promise<Set<string>> => {
	if (recipients.length === 0) return new Set();

	const pingedAt = deps.now();

	const claimed = await inBatches(deps.db, recipients, (db, batch) =>
		db
			.insert(deps.tables.messagePings)
			.values(
				batch.map((recipient) => ({
					space: message.space,
					messageAuthor: message.author,
					messageRkey: message.rkey,
					recipient,
					community: message.community,
					pingedAt,
				})),
			)
			.onConflictDoNothing()
			.returning({ recipient: deps.tables.messagePings.recipient }),
	);

	return new Set(claimed.map((row) => row.recipient));
};
