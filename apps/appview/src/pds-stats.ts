import type { Database } from "@colibri-social/appview-db";
import { and, count, eq, gte, isNotNull, or } from "drizzle-orm";
import { getDomain } from "tldts";
import { isBlueskyHost, type PdsSoftware } from "./pds-software.js";

export type PdsAccounts = {
	software: PdsSoftware;
	operator: string;
	count: number;
};

export type PdsStatsOptions = {
	lookup: (pds: string) => Promise<PdsSoftware>;
	ttlMs?: number;
	now?: () => number;
	topOperators?: number;
};

type PdsRow = {
	pds: string;
	count: number;
};

const PDS_STATS_TTL_MS = 15 * 60 * 1000;
const ACTIVE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const TOP_OPERATORS = 12;

export const operatorOf = (pds: string) => {
	let hostname: string;

	try {
		hostname = new URL(pds).hostname;
	} catch {
		return "other";
	}

	if (isBlueskyHost(hostname)) return "Bluesky";

	return getDomain(hostname) ?? hostname;
};

const topOperators = (rows: PdsRow[], limit: number) => {
	const totals = new Map<string, number>();

	for (const row of rows) {
		const operator = operatorOf(row.pds);

		totals.set(operator, (totals.get(operator) ?? 0) + row.count);
	}

	totals.delete("other");

	const ranked = [...totals].sort((a, b) => b[1] - a[1]).slice(0, limit);

	return new Set(ranked.map(([operator]) => operator));
};

export const createPdsStats = (database: Database, options: PdsStatsOptions) => {
	const { db, tables } = database;
	const presence = tables.userPresence;
	const identity = tables.identityCache;
	const ttl = options.ttlMs ?? PDS_STATS_TTL_MS;
	const now = options.now ?? Date.now;
	const limit = options.topOperators ?? TOP_OPERATORS;
	let latest: PdsAccounts[] = [];
	let measuredAt: number | undefined;
	let refreshing: Promise<PdsAccounts[]> | undefined;

	const activeRows = async (): Promise<PdsRow[]> => {
		const since = new Date(now() - ACTIVE_WINDOW_MS).toISOString();

		const rows = await db
			.select({ pds: identity.pds, count: count() })
			.from(presence)
			.innerJoin(identity, eq(identity.did, presence.did))
			.where(
				and(
					isNotNull(identity.pds),
					or(eq(presence.derivedState, "online"), gte(presence.updatedAt, since)),
				),
			)
			.groupBy(identity.pds);

		return rows.flatMap((row) => {
			return row.pds ? [{ pds: row.pds, count: Number(row.count) }] : [];
		});
	};

	const measure = async (): Promise<PdsAccounts[]> => {
		const rows = await activeRows();
		const kept = topOperators(rows, limit);
		const totals = new Map<string, PdsAccounts>();

		const softwares = await Promise.all(rows.map((row) => options.lookup(row.pds)));

		rows.forEach((row, i) => {
			const software = softwares[i] ?? "other";
			const named = operatorOf(row.pds);
			const operator = kept.has(named) ? named : "other";
			const key = `${software}\u0000${operator}`;
			const entry = totals.get(key) ?? { software, operator, count: 0 };

			entry.count += row.count;
			totals.set(key, entry);
		});

		return [...totals.values()];
	};

	const refresh = () => {
		const at = now();

		refreshing = measure()
			.then((result) => {
				latest = result;
				measuredAt = at;

				return result;
			})
			.finally(() => {
				refreshing = undefined;
			});

		return refreshing;
	};

	return {
		read: (): PdsAccounts[] => {
			const stale = measuredAt === undefined || now() - measuredAt >= ttl;

			if (stale && !refreshing) refresh().catch(() => undefined);

			return latest;
		},
		refresh,
	};
};
