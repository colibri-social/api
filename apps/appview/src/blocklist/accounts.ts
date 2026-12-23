import { mapWithConcurrency } from "@colibri-social/identity";
import { eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import { hostKey } from "./host-index.js";

export type AccountsContext = Pick<BaseContext, "database" | "identity" | "config">;

const cachedOn = async (
	{ database }: AccountsContext,
	hosts: ReadonlySet<string>,
): Promise<string[]> => {
	const { db, tables } = database;
	const { identityCache } = tables;

	const endpoints = await db
		.selectDistinct({ pds: identityCache.pds })
		.from(identityCache)
		.where(isNotNull(identityCache.pds));

	const matching = endpoints.flatMap(({ pds }) => {
		return pds && hosts.has(hostKey(pds) ?? "") ? [pds] : [];
	});

	if (matching.length === 0) return [];

	const rows = await db
		.select({ did: identityCache.did })
		.from(identityCache)
		.where(inArray(identityCache.pds, matching));

	return rows.map(({ did }) => did);
};

const uncachedAccounts = async ({ database }: AccountsContext): Promise<string[]> => {
	const { db, tables } = database;
	const { identityCache, members, polyfillRepos, spaceRepos } = tables;

	const synced = await db
		.selectDistinct({ did: spaceRepos.author })
		.from(spaceRepos)
		.leftJoin(identityCache, eq(identityCache.did, spaceRepos.author))
		.where(isNull(identityCache.pds));

	const hosted = await db
		.selectDistinct({ did: polyfillRepos.author })
		.from(polyfillRepos)
		.leftJoin(identityCache, eq(identityCache.did, polyfillRepos.author))
		.where(isNull(identityCache.pds));

	const joined = await db
		.selectDistinct({ did: members.did })
		.from(members)
		.leftJoin(identityCache, eq(identityCache.did, members.did))
		.where(isNull(identityCache.pds));

	return [...new Set([...synced, ...hosted, ...joined].map(({ did }) => did))];
};

export const accountsOn = async (
	ctx: AccountsContext,
	hosts: ReadonlySet<string>,
): Promise<string[]> => {
	if (hosts.size === 0) return [];

	const cached = new Set(await cachedOn(ctx, hosts));
	const candidates = [...new Set([...cached, ...(await uncachedAccounts(ctx))])];

	const checked = await mapWithConcurrency(
		candidates,
		ctx.config.IDENTITY_CONCURRENCY,
		async (did) => {
			const identity = await ctx.identity.resolveDid(did).catch(() => null);

			if (!identity) return cached.has(did);

			return identity.pds !== null && hosts.has(hostKey(identity.pds) ?? "");
		},
	);

	return candidates.filter((_, index) => checked[index]);
};
