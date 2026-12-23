import type { Database } from "@colibri-social/appview-db";
import { and, eq, isNull, notInArray } from "drizzle-orm";

export type BlockedHostRow = {
	host: string;
	source: string;
	labeledAt: string;
	expiresAt: string | null;
	unblockedAt: string | null;
	purgedAt: string | null;
};

export type HostLabel = {
	host: string;
	blocked: boolean;
	labeledAt: string;
	expiresAt: string | null;
};

export type BlockedHostStore = {
	active: (source: string, now: Date) => Promise<string[]>;
	rows: () => Promise<BlockedHostRow[]>;
	cursor: (source: string) => Promise<number | null>;
	apply: (source: string, labels: readonly HostLabel[], cursor: number) => Promise<void>;
	replace: (source: string, labels: readonly HostLabel[], cursor: number) => Promise<void>;
	markPurged: (row: BlockedHostRow) => Promise<void>;
	remove: (row: BlockedHostRow) => Promise<void>;
};

const cursorKey = (source: string): string => {
	return `labeler.cursor:${source}`;
};

export const createBlockedHostStore = (database: Database): BlockedHostStore => {
	const { db, tables } = database;
	const { blockedHosts, serviceState } = tables;

	const isSame = (row: BlockedHostRow) => {
		return and(
			eq(blockedHosts.host, row.host),
			eq(blockedHosts.source, row.source),
			eq(blockedHosts.labeledAt, row.labeledAt),
			row.unblockedAt === null
				? isNull(blockedHosts.unblockedAt)
				: eq(blockedHosts.unblockedAt, row.unblockedAt),
		);
	};

	const write = async (
		source: string,
		labels: readonly HostLabel[],
		cursor: number,
		snapshot: boolean,
	): Promise<void> => {
		const now = new Date().toISOString();

		await db.transaction(async (tx) => {
			if (snapshot) {
				const kept = labels.filter((label) => label.blocked).map((label) => label.host);

				await tx
					.update(blockedHosts)
					.set({ unblockedAt: now })
					.where(
						and(
							isNull(blockedHosts.unblockedAt),
							eq(blockedHosts.source, source),
							...(kept.length > 0 ? [notInArray(blockedHosts.host, kept)] : []),
						),
					);
			}

			for (const label of labels) {
				if (!label.blocked) {
					await tx
						.update(blockedHosts)
						.set({ unblockedAt: now })
						.where(and(eq(blockedHosts.host, label.host), isNull(blockedHosts.unblockedAt)));

					continue;
				}

				const row = {
					host: label.host,
					source,
					labeledAt: label.labeledAt,
					expiresAt: label.expiresAt,
					unblockedAt: null,
					purgedAt: null,
				};

				await tx
					.insert(blockedHosts)
					.values(row)
					.onConflictDoUpdate({ target: blockedHosts.host, set: row });
			}

			const state = {
				key: cursorKey(source),
				value: String(cursor),
				updatedAt: now,
			};

			await tx
				.insert(serviceState)
				.values(state)
				.onConflictDoUpdate({ target: serviceState.key, set: state });
		});
	};

	return {
		active: async (source, now) => {
			const rows = await db
				.select({ host: blockedHosts.host, expiresAt: blockedHosts.expiresAt })
				.from(blockedHosts)
				.where(and(eq(blockedHosts.source, source), isNull(blockedHosts.unblockedAt)));

			return rows
				.filter(({ expiresAt }) => !expiresAt || Date.parse(expiresAt) > now.getTime())
				.map(({ host }) => host);
		},

		rows: () => db.select().from(blockedHosts),

		cursor: async (source) => {
			const [row] = await db
				.select({ value: serviceState.value })
				.from(serviceState)
				.where(eq(serviceState.key, cursorKey(source)))
				.limit(1);

			const parsed = row ? Number(row.value) : Number.NaN;

			return Number.isFinite(parsed) ? parsed : null;
		},

		apply: (source, labels, cursor) => write(source, labels, cursor, false),
		replace: (source, labels, cursor) => write(source, labels, cursor, true),

		markPurged: async (row) => {
			await db.update(blockedHosts).set({ purgedAt: new Date().toISOString() }).where(isSame(row));
		},

		remove: async (row) => {
			await db.delete(blockedHosts).where(isSame(row));
		},
	};
};
