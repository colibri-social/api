import { describe, expect, it } from "vitest";
import { POOL_IDLE_MS, poolConfig } from "./pool.js";

describe("poolConfig", () => {
	it("keeps idle connections open for minutes with TCP keepalive", () => {
		expect(poolConfig("postgres://db/colibri", 20, 10_000)).toEqual({
			connectionString: "postgres://db/colibri",
			max: 20,
			connectionTimeoutMillis: 10_000,
			idleTimeoutMillis: POOL_IDLE_MS,
			keepAlive: true,
		});

		expect(POOL_IDLE_MS).toBeGreaterThanOrEqual(60_000);
	});
});
