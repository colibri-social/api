import type { Database } from "@colibri-social/appview-db";
import { and, desc, eq, getTableColumns, gte, sql } from "drizzle-orm";
import { groupBySpace, type MessageRow } from "./channel-moves.js";
import { forEachValue } from "./wanted-values.js";

export type RecentAuthor = {
	space: string;
	author: string;
};

const amongNewest = ({ tables }: Database, perSpace: number) => {
	const { messages } = tables;

	const oldestWanted = sql`(
		select newer.placement from ${messages} as newer
		where newer.space = wanted.value
		order by newer.placement desc
		limit 1 offset ${perSpace - 1}
	)`;

	return and(
		eq(messages.space, sql`wanted.value`),
		gte(messages.placement, sql`coalesce(${oldestWanted}, '')`),
	);
};

export const newestMessages = async (
	database: Database,
	spaces: readonly string[],
	perSpace: number,
): Promise<Map<string, MessageRow[]>> => {
	if (spaces.length === 0) return new Map();

	const { messages } = database.tables;

	const rows = await database.db
		.select(getTableColumns(messages))
		.from(forEachValue(database, spaces))
		.innerJoin(messages, amongNewest(database, perSpace))
		.orderBy(desc(messages.placement));

	return groupBySpace(rows);
};

export const newestAuthors = async (
	database: Database,
	spaces: readonly string[],
	perSpace: number,
): Promise<RecentAuthor[]> => {
	if (spaces.length === 0) return [];

	const { messages } = database.tables;

	return database.db
		.select({ space: messages.space, author: messages.author })
		.from(forEachValue(database, spaces))
		.innerJoin(messages, amongNewest(database, perSpace))
		.orderBy(desc(messages.placement));
};
