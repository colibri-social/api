import { describe, expect, it } from "vitest";
import { RecentMap } from "./recent-map.js";

describe("RecentMap", () => {
	it("keeps entries that are read again and drops the others", () => {
		const map = new RecentMap<string, number>(2);

		map.set("read", 1);
		map.set("ignored", 2);
		map.set("third", 3);

		expect(map.get("read")).toBe(1);

		map.set("fourth", 4);

		expect(map.get("read")).toBe(1);
		expect(map.get("ignored")).toBeUndefined();
	});

	it("never holds more than two generations", () => {
		const map = new RecentMap<number, number>(100);

		for (let entry = 0; entry < 10_000; entry += 1) map.set(entry, entry);

		expect(map.size).toBeLessThanOrEqual(200);
	});
});
