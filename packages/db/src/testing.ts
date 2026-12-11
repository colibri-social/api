import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SQL } from "drizzle-orm";
import pg from "pg";
import { type Database, openDatabase } from "./client.js";
import { runMigrations } from "./migrate.js";

export type TestDatabase = Database & { url: string; destroy: () => Promise<void> };

export type TestDatabaseOptions = {
	migrate?: (database: Database) => Promise<void>;
};

type RawExecutor = { execute: (query: SQL) => Promise<unknown> };

type RawRunner = { run: (query: SQL) => Promise<unknown> };

const withAdmin = async (url: string, statement: string): Promise<void> => {
	const admin = new pg.Client({ connectionString: url });

	await admin.connect();

	try {
		await admin.query(statement);
	} finally {
		await admin.end();
	}
};

const BACKEND_EXIT_TIMEOUT_MS = 5_000;
const BACKEND_EXIT_POLL_MS = 25;

const waitForBackendsToExit = async (adminUrl: string, name: string): Promise<void> => {
	const admin = new pg.Client({ connectionString: adminUrl });
	const deadline = Date.now() + BACKEND_EXIT_TIMEOUT_MS;

	await admin.connect();

	try {
		while (Date.now() < deadline) {
			const { rows } = await admin.query<{ count: number }>(
				"select count(*)::int as count from pg_stat_activity where datname = $1",
				[name],
			);

			if (rows[0]?.count === 0) {
				return;
			}

			await new Promise((resolve) => setTimeout(resolve, BACKEND_EXIT_POLL_MS));
		}
	} finally {
		await admin.end();
	}
};

const openPostgresTestDatabase = async (
	adminUrl: string,
	migrate: (database: Database) => Promise<void>,
): Promise<TestDatabase> => {
	const name = `colibri_test_${randomBytes(6).toString("hex")}`;
	const url = new URL(adminUrl);

	await withAdmin(adminUrl, `create database ${name}`);

	url.pathname = `/${name}`;

	const database = openDatabase({ url: url.toString(), maxConnections: 4 });

	await migrate(database);

	return {
		...database,
		url: url.toString(),
		destroy: async () => {
			await database.close();
			await waitForBackendsToExit(adminUrl, name);
			await withAdmin(adminUrl, `drop database if exists ${name} with (force)`);
		},
	};
};

const openSqliteTestDatabase = async (
	migrate: (database: Database) => Promise<void>,
): Promise<TestDatabase> => {
	const directory = mkdtempSync(join(tmpdir(), "colibri-test-"));
	const url = `file:${join(directory, "test.db")}`;
	const database = openDatabase({ url });

	await migrate(database);

	return {
		...database,
		url,
		destroy: async () => {
			await database.close();
			rmSync(directory, { recursive: true, force: true });
		},
	};
};

export const openTestDatabase = async ({
	migrate = runMigrations,
}: TestDatabaseOptions = {}): Promise<TestDatabase> => {
	const adminUrl = process.env.TEST_DATABASE_URL;

	if (adminUrl) {
		return openPostgresTestDatabase(adminUrl, migrate);
	}

	return openSqliteTestDatabase(migrate);
};

export const runRaw = async (database: Database, statement: SQL): Promise<void> => {
	if (database.dialect === "postgres") {
		await (database.primary as unknown as RawExecutor).execute(statement);

		return;
	}

	await (database.primary as unknown as RawRunner).run(statement);
};
