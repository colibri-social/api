import { createClient, type ResultSet } from "@libsql/client";
import { sql } from "drizzle-orm";
import { drizzle as drizzleLibsql, type LibSQLDatabase } from "drizzle-orm/libsql";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { withReplicas } from "drizzle-orm/pg-core";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import pg from "pg";
import { FollowingPool } from "./following.js";
import { isMultiHost } from "./hosts.js";
import {
	type AdvisoryLock,
	countsOf,
	createLockPools,
	grantedLock,
	type PoolCounts,
	postgresAdvisoryLock,
} from "./lock.js";
import { poolConfig } from "./pool.js";
import { schema as pgTables } from "./schema/pg.js";
import { type Schema, schema as sqliteTables } from "./schema/sqlite.js";

const POOL_WAIT_MS = 10_000;

export type Dialect = "sqlite" | "postgres";

export type PoolStats = PoolCounts & {
	pool: "primary" | "replica" | "lock";
};

export type Db = LibSQLDatabase<Schema>;

export type Database = {
	db: Db;
	primary: Db;
	tables: Schema;
	dialect: Dialect;
	ping: () => Promise<void>;
	pingLocal: () => Promise<void>;
	advisoryLock: (key: number) => AdvisoryLock;
	primaryUrl: () => Promise<string | null>;
	onPrimaryChange: (listener: (url: string) => void) => () => void;
	waitForReplay: (lsn: string, timeoutMs: number) => Promise<boolean>;
	writeLsn: () => Promise<string | null>;
	poolStats: () => PoolStats[];
	close: () => Promise<void>;
};

export type DatabaseOptions = {
	url: string;
	authToken?: string;
	maxConnections?: number;
	poolWaitMs?: number;
	readUrl?: string;
	readMaxConnections?: number;
	onPoolError?: (error: Error) => void;
};

export const dialectFor = (url: string): Dialect => {
	return /^postgres(ql)?:\/\//.test(url) ? "postgres" : "sqlite";
};

const asCanonical = <T>(value: unknown): T => {
	return value as T;
};

const openSqlite = ({ url, authToken }: DatabaseOptions): Database => {
	const client = createClient(authToken ? { url, authToken } : { url });
	const db = drizzleLibsql(client, { schema: sqliteTables });

	return {
		db,
		primary: db,
		tables: sqliteTables,
		dialect: "sqlite",
		ping: async () => {
			await db.run(sql`select 1`);
		},
		pingLocal: async () => {
			await db.run(sql`select 1`);
		},
		advisoryLock: () => grantedLock(),
		primaryUrl: async () => null,
		onPrimaryChange: () => () => {},
		waitForReplay: async () => true,
		writeLsn: async () => null,
		poolStats: () => [],
		close: async () => client.close(),
	};
};

const openPostgres = ({
	url,
	maxConnections,
	poolWaitMs = POOL_WAIT_MS,
	readUrl,
	readMaxConnections,
	onPoolError = () => {},
}: DatabaseOptions): Database => {
	const max = maxConnections ?? 20;

	const following = isMultiHost(url) ? new FollowingPool({ url, max, waitMs: poolWaitMs }) : null;

	const pool = following ?? new pg.Pool(poolConfig(url, max, poolWaitMs));

	pool.on("error", onPoolError);

	const primary = drizzlePg(pool, { schema: pgTables });

	const readPool = readUrl
		? new pg.Pool(poolConfig(readUrl, readMaxConnections ?? max, poolWaitMs))
		: null;

	readPool?.on("error", onPoolError);

	const lockPools = createLockPools();

	const db = readPool
		? withReplicas(primary, [drizzlePg(readPool, { schema: pgTables })])
		: primary;

	return {
		db: asCanonical<Db>(db),
		primary: asCanonical<Db>(primary),
		tables: asCanonical<Schema>(pgTables),
		dialect: "postgres",
		ping: async () => {
			await primary.execute(sql`select 1`);
		},
		pingLocal: async () => {
			await (readPool ?? pool).query("select 1");
		},
		advisoryLock: (key) =>
			postgresAdvisoryLock(following ? () => following.primaryUrl() : url, key, lockPools),
		primaryUrl: async () => (following ? following.primaryUrl() : url),
		onPrimaryChange: (listener) => following?.onSwitch(listener) ?? (() => {}),
		waitForReplay: (lsn, timeoutMs) => {
			return readPool ? waitForReplay(readPool, lsn, timeoutMs) : Promise.resolve(true);
		},
		writeLsn: async () => {
			if (!readPool) return null;

			const result = await pool.query<{ lsn: string }>("select pg_current_wal_lsn()::text as lsn");

			return result.rows[0]?.lsn ?? null;
		},
		poolStats: () => {
			const primaryCounts = following ? following.counts() : countsOf(pool);
			const stats: PoolStats[] = [{ pool: "primary", ...primaryCounts }];

			if (readPool) stats.push({ pool: "replica", ...countsOf(readPool) });

			stats.push({ pool: "lock", ...lockPools.counts() });

			return stats;
		},
		close: async () => {
			await pool.end();
			await readPool?.end();
			await lockPools.close();
		},
	};
};

const REPLAY_POLL_MS = 50;

const waitForReplay = async (pool: pg.Pool, lsn: string, timeoutMs: number): Promise<boolean> => {
	const deadline = Date.now() + timeoutMs;

	while (true) {
		const result = await pool.query<{ caught_up: boolean | null }>(
			"select pg_last_wal_replay_lsn() >= $1::pg_lsn as caught_up",
			[lsn],
		);

		const caughtUp = result.rows[0]?.caught_up;

		if (caughtUp !== false) {
			return true;
		}

		if (Date.now() >= deadline) {
			return false;
		}

		await new Promise((resolve) => setTimeout(resolve, REPLAY_POLL_MS));
	}
};

export const openDatabase = (options: DatabaseOptions): Database => {
	return dialectFor(options.url) === "postgres" ? openPostgres(options) : openSqlite(options);
};

export type Queryable = BaseSQLiteDatabase<"async", ResultSet, Schema>;
