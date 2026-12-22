import type { Database } from "@colibri-social/appview-db";
import { and, desc, eq, getTableColumns, gte, sql } from "drizzle-orm";
import { groupBySpace, type MessageRow } from "./channel-moves.js";

export type RecentAuthor = {
	space: string;
	author: string;
};

const wantedSpaces = ({ dialect }: Database, spaces: readonly string[]) => {
	const unique = [...new Set(spaces)];

	if (dialect === "postgres") return sql`unnest(${sql.param(unique)}::text[]) as wanted(space)`;

	return sql`(select value as space from json_each(${JSON.stringify(unique)})) as wanted`;
};

const amongNewest = ({ tables }: Database, perSpace: number) => {
	const { messages } = tables;

	const oldestWanted = sql`(
		select newer.placement from ${messages} as newer
		where newer.space = wanted.space
		order by newer.placement desc
		limit 1 offset ${perSpace - 1}
	)`;

	return and(
		eq(messages.space, sql`wanted.space`),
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
		.from(wantedSpaces(database, spaces))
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
		.from(wantedSpaces(database, spaces))
		.innerJoin(messages, amongNewest(database, perSpace))
		.orderBy(desc(messages.placement));
};
