import { describe, expect, it, vi } from "vitest";
import { createTtlCache } from "./ttl-cache.js";

const cacheAt = (maxEntries = 10) => {
	let clock = 0;

	const cache = createTtlCache<string>({ ttlMs: 1_000, maxEntries, now: () => clock });

	return {
		cache,
		advance: (ms: number) => {
			clock += ms;
		},
	};
};

describe("createTtlCache", () => {
	it("reuses a value until it expires", async () => {
		const { cache, advance } = cacheAt();
		const load = vi.fn(async () => "value");

		await cache.get("key", load);
		await cache.get("key", load);
		advance(1_000);
		await cache.get("key", load);

		expect(load).toHaveBeenCalledTimes(2);
	});

	it("loads again after a failure", async () => {
		const { cache } = cacheAt();
		const load = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue("value");

		await expect(cache.get("key", load)).rejects.toThrow("down");
		await expect(cache.get("key", load)).resolves.toBe("value");
	});

	it("stays within its entry limit", async () => {
		const { cache } = cacheAt(2);
		const load = vi.fn(async () => "value");

		await cache.get("a", load);
		await cache.get("b", load);
		await cache.get("c", load);
		await cache.get("a", load);

		expect(load).toHaveBeenCalledTimes(4);
	});
});
