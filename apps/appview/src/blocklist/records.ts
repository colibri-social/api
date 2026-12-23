import { anyOf } from "@colibri-social/appview-db";
import { applyChange } from "@colibri-social/projections";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import { isAuthoritativeHere, repoHostMode } from "../polyfill/host-mode.js";

export type RecordsContext = Pick<
	BaseContext,
	"database" | "projections" | "syncStore" | "sync" | "log"
>;

type Repo = { space: string; author: string };

const DID_BATCH = 500;

const batches = <T>(items: readonly T[]): T[][] => {
	const out: T[][] = [];

	for (let start = 0; start < items.length; start += DID_BATCH) {
		out.push(items.slice(start, start + DID_BATCH));
	}

	return out;
};

const hostedRepos = async (
	{ database }: RecordsContext,
	dids: readonly string[],
): Promise<Repo[]> => {
	const { polyfillRepos } = database.tables;

	return database.db
		.select({ space: polyfillRepos.space, author: polyfillRepos.author })
		.from(polyfillRepos)
		.where(
			and(
				anyOf(polyfillRepos.author, dids),
				inArray(polyfillRepos.mode, ["polyfill", "migrating"]),
			),
		);
};

const syncedRepos = async (
	{ database }: RecordsContext,
	dids: readonly string[],
): Promise<Repo[]> => {
	const { spaceRepos } = database.tables;

	return database.db
		.select({ space: spaceRepos.space, author: spaceRepos.author })
		.from(spaceRepos)
		.where(anyOf(spaceRepos.author, dids));
};

const storedRecords = ({ database }: RecordsContext, { space, author }: Repo) => {
	const { records } = database.tables;

	return database.db
		.select({
			collection: records.collection,
			rkey: records.rkey,
			cid: records.cid,
			value: records.value,
		})
		.from(records)
		.where(and(eq(records.space, space), eq(records.author, author)))
		.orderBy(asc(records.rkey));
};

const hideHosted = async (ctx: RecordsContext, repo: Repo): Promise<void> => {
	const stored = await storedRecords(ctx, repo);

	await ctx.database.db.transaction(async (tx) => {
		await applyChange(
			{ ...ctx.projections, db: tx },
			{
				...repo,
				puts: [],
				deletes: stored.map(({ collection, rkey }) => ({ collection, rkey })),
			},
		);
	});
};

const showHosted = async (ctx: RecordsContext, repo: Repo): Promise<void> => {
	const stored = await storedRecords(ctx, repo);
	const { burstLimits: _, ...projections } = ctx.projections;

	await ctx.database.db.transaction(async (tx) => {
		await applyChange(
			{ ...projections, db: tx, admittedBefore: () => true },
			{ ...repo, puts: stored, deletes: [] },
		);
	});
};

const dropSynced = async (ctx: RecordsContext, { space, author }: Repo): Promise<void> => {
	if (isAuthoritativeHere(await repoHostMode(ctx.database, space, author))) return;

	await ctx.syncStore.dropRepo(space, author);
	ctx.sync.notifyRepoRemoved(space, author, {});
};

const forgetCopies = async (
	{ database }: RecordsContext,
	dids: readonly string[],
): Promise<void> => {
	const { db, tables } = database;

	const copies = [
		{ table: tables.profileCache, column: tables.profileCache.did },
		{ table: tables.actorActivity, column: tables.actorActivity.did },
		{ table: tables.actorAppviews, column: tables.actorAppviews.did },
		{ table: tables.emojiItems, column: tables.emojiItems.owner },
		{ table: tables.emojiPacks, column: tables.emojiPacks.owner },
		{ table: tables.emojiPackItems, column: tables.emojiPackItems.owner },
		{ table: tables.emojiBackfills, column: tables.emojiBackfills.owner },
	];

	for (const { table, column } of copies) await db.delete(table).where(anyOf(column, dids));
};

export const hideAccounts = async (ctx: RecordsContext, dids: readonly string[]): Promise<void> => {
	for (const batch of batches(dids)) {
		for (const repo of await hostedRepos(ctx, batch)) await hideHosted(ctx, repo);
		for (const repo of await syncedRepos(ctx, batch)) await dropSynced(ctx, repo);

		await forgetCopies(ctx, batch);
	}
};

const spacesOf = async (
	{ database }: RecordsContext,
	dids: readonly string[],
): Promise<string[]> => {
	const { db, tables } = database;

	const communities = await db
		.selectDistinct({ did: tables.members.community })
		.from(tables.members)
		.where(anyOf(tables.members.did, dids));

	const rows = await db
		.select({ uri: tables.spaces.uri })
		.from(tables.spaces)
		.where(
			or(
				anyOf(tables.spaces.authority, dids),
				anyOf(
					tables.spaces.community,
					communities.map(({ did }) => did),
				),
			),
		);

	return rows.map(({ uri }) => uri);
};

export const showAccounts = async (ctx: RecordsContext, dids: readonly string[]): Promise<void> => {
	const spaces = new Set<string>();

	for (const batch of batches(dids)) {
		for (const repo of await hostedRepos(ctx, batch)) await showHosted(ctx, repo);
		for (const space of await spacesOf(ctx, batch)) spaces.add(space);
	}

	for (const space of spaces) ctx.sync.sweepNewSpace(space);
};
