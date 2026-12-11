import type { Database } from "@colibri-social/appview-db";
import { messageRefKey, settleReplies } from "@colibri-social/projections";
import { eq, isNotNull } from "drizzle-orm";
import type { Logger } from "./logger.js";

export type RepairOptions = {
	apply: boolean;
	log: Pick<Logger, "info">;
};

type PlacedRow = {
	author: string;
	rkey: string;
	placement: string;
	parentAuthor: string | null;
	parentRkey: string | null;
};

const misplacedParents = (rows: readonly PlacedRow[]): PlacedRow[] => {
	const byKey = new Map(rows.map((row) => [messageRefKey(row.author, row.rkey), row]));
	const parents = new Map<string, PlacedRow>();

	for (const row of rows) {
		if (!row.parentAuthor || !row.parentRkey) continue;

		const parent = byKey.get(messageRefKey(row.parentAuthor, row.parentRkey));

		if (parent && row.placement <= parent.placement) {
			parents.set(messageRefKey(parent.author, parent.rkey), parent);
		}
	}

	return [...parents.values()].sort((a, b) =>
		a.placement < b.placement ? -1 : a.placement > b.placement ? 1 : 0,
	);
};

export const repairReplyPlacements = async (
	database: Database,
	options: RepairOptions,
): Promise<number> => {
	const { db, tables } = database;
	const table = tables.messages;

	const spaces = await db
		.selectDistinct({ space: table.space })
		.from(table)
		.where(isNotNull(table.parentRkey));

	let repaired = 0;

	for (const { space } of spaces) {
		const rows = await db
			.select({
				author: table.author,
				rkey: table.rkey,
				placement: table.placement,
				parentAuthor: table.parentAuthor,
				parentRkey: table.parentRkey,
			})
			.from(table)
			.where(eq(table.space, space));

		const parents = misplacedParents(rows);

		if (parents.length === 0) continue;

		options.log.info({ space, parents: parents.length, apply: options.apply }, "repair.space");
		repaired += parents.length;

		if (!options.apply) continue;

		for (const parent of parents) {
			await settleReplies(database, { space, ...parent });
		}
	}

	return repaired;
};
