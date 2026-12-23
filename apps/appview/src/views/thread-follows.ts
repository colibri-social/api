import { movedAuthorDestinations } from "@colibri-social/projections";
import { and, eq, inArray } from "drizzle-orm";
import { threadEvent } from "../announce.js";
import type { BaseContext } from "../context-base.js";
import type { ThreadViews } from "./thread.js";

const recordedFollows = async (
	ctx: BaseContext,
	did: string,
	spaces?: readonly string[],
): Promise<string[]> => {
	const table = ctx.database.tables.threadFollows;
	const filters = [eq(table.did, did)];

	if (spaces) filters.push(inArray(table.space, [...spaces]));

	const rows = await ctx.database.db
		.select({ space: table.space })
		.from(table)
		.where(and(...filters));

	return rows.map((row) => row.space);
};

const leftSpaces = async (
	ctx: BaseContext,
	did: string,
	spaces: readonly string[],
): Promise<Set<string>> => {
	if (spaces.length === 0) return new Set();

	const table = ctx.database.tables.leftThreads;

	const rows = await ctx.database.db
		.select({ space: table.space })
		.from(table)
		.where(and(eq(table.did, did), inArray(table.space, [...spaces])));

	return new Set(rows.map((row) => row.space));
};

export const followedThreads = async (
	ctx: BaseContext,
	did: string,
	sources: readonly string[],
	spaces?: readonly string[],
): Promise<Set<string>> => {
	if (spaces?.length === 0) return new Set();

	const [recorded, moved] = await Promise.all([
		recordedFollows(ctx, did, spaces),
		movedAuthorDestinations(ctx.database, did, sources, spaces),
	]);

	const left = await leftSpaces(ctx, did, [...moved]);
	const followed = new Set(recorded);

	for (const space of moved) {
		if (!left.has(space)) followed.add(space);
	}

	return followed;
};

export const publishThreadToUser = async (
	ctx: BaseContext,
	threads: ThreadViews,
	space: string,
	did: string,
): Promise<void> => {
	const row = await threads.row(space);

	if (!row) return;

	const authz = await ctx.loader.authz(row.community, did);
	const view = await threads.view(row, authz, did);

	if (!view) return;

	ctx.announce.toUser(
		did,
		threadEvent("update", row.community, {
			channel: row.channel,
			thread: view,
		}),
	);
};
