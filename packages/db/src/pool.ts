import type pg from "pg";

export const POOL_IDLE_MS = 5 * 60_000;

export const poolConfig = (
	connectionString: string,
	max: number,
	waitMs?: number,
): pg.PoolConfig => {
	return {
		connectionString,
		max,
		connectionTimeoutMillis: waitMs,
		idleTimeoutMillis: POOL_IDLE_MS,
		keepAlive: true,
	};
};
