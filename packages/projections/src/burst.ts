import { firstTidAt, tidTime } from "@colibri-social/space";
import { type AnyColumn, and, eq, gte, inArray, lt, type SQL, sql } from "drizzle-orm";
import type { ProjectionDeps, RecordRef } from "./context.js";
import type { AdmittedRows } from "./projector.js";

export type BurstScope = "channel" | "space" | "global";

export type BurstWindow = {
	ms: number;
	channel: number;
	space: number;
	global: number;
};

export type BurstLimits = Record<AdmittedRows, readonly BurstWindow[]>;

export type BurstHit = {
	scope: BurstScope;
	windowMs: number;
	limit: number;
	freesAt: number;
};

const SCOPES: readonly BurstScope[] = ["channel", "space", "global"];

const countWhere = (condition: SQL) => {
	return sql<number>`coalesce(sum(case when ${condition} then 1 else 0 end), 0)`;
};

const oldestWhere = (column: SQL | AnyColumn, condition: SQL) => {
	return sql<string | null>`min(case when ${condition} then ${column} end)`;
};

const windowLabel = (ms: number): string => {
	if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
	if (ms % 60_000 === 0) return `${ms / 60_000}m`;
	if (ms % 1000 === 0) return `${ms / 1000}s`;

	return `${ms}ms`;
};

export const burstRefusalReason = (hit: BurstHit): string => {
	return `rate limited: ${hit.limit} per ${windowLabel(hit.windowMs)} in ${hit.scope}`;
};

const spaceFilter = (
	deps: Pick<ProjectionDeps, "db" | "tables">,
	rows: AdmittedRows,
	community: string,
): SQL => {
	if (rows === "messages") return eq(deps.tables.messages.community, community);

	const { spaces } = deps.tables;

	return inArray(
		deps.tables.reactions.space,
		deps.db.select({ uri: spaces.uri }).from(spaces).where(eq(spaces.community, community)),
	);
};

export const burstHit = async (
	deps: Pick<ProjectionDeps, "db" | "tables">,
	rows: AdmittedRows,
	ref: RecordRef,
	windows: readonly BurstWindow[],
	pending = 0,
): Promise<BurstHit | null> => {
	const keyTime = tidTime(ref.rkey);

	if (keyTime === null || windows.length === 0) return null;

	const table = deps.tables[rows];
	const longest = Math.max(...windows.map((window) => window.ms));
	const community = ref.space.community;

	const conditions: Record<BurstScope, SQL | undefined> = {
		channel: eq(table.space, ref.space.uri),
		space: community ? spaceFilter(deps, rows, community) : undefined,
		global: undefined,
	};

	const columns: Record<string, SQL<number> | SQL<string | null>> = {};

	for (const [index, window] of windows.entries()) {
		const recent = gte(table.rkey, firstTidAt(keyTime - window.ms));

		for (const scope of SCOPES) {
			const scoped = conditions[scope];

			if (scope === "space" && !scoped) continue;

			const condition = scoped ? (and(recent, scoped) as SQL) : recent;

			columns[`${scope}${index}`] = countWhere(condition);
			columns[`${scope}${index}oldest`] = oldestWhere(table.rkey, condition);
		}
	}

	const [counts] = await deps.db
		.select(columns)
		.from(table)
		.where(
			and(
				eq(table.author, ref.author),
				gte(table.rkey, firstTidAt(keyTime - longest)),
				lt(table.rkey, ref.rkey),
			),
		);

	for (const [index, window] of windows.entries()) {
		for (const scope of SCOPES) {
			const stored = counts?.[`${scope}${index}`];

			if (stored === undefined) continue;

			const count = Number(stored) + pending;

			if (count < window[scope]) continue;

			const oldest = counts?.[`${scope}${index}oldest`];
			const oldestTime = typeof oldest === "string" ? tidTime(oldest) : null;

			return {
				scope,
				windowMs: window.ms,
				limit: window[scope],
				freesAt: (oldestTime ?? keyTime) + window.ms,
			};
		}
	}

	return null;
};
