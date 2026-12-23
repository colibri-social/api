import { beforeEach, describe, expect, it } from "vitest";
import { ExpiringMap } from "./expiring-map.js";

let now: number;
let map: ExpiringMap<string>;

beforeEach(() => {
	now = 0;
	map = new ExpiringMap({ ttlMs: 1_000, maxEntries: 2, now: () => now });
});

describe("ExpiringMap", () => {
	it("returns a value until its time is up", () => {
		map.set("a", "first");
		now = 999;

		expect(map.get("a")).toBe("first");

		now = 1_000;

		expect(map.get("a")).toBeUndefined();
		expect(map.size).toBe(0);
	});

	it("restarts the time when a value is set again", () => {
		map.set("a", "first");
		now = 900;
		map.set("a", "second");
		now = 1_500;

		expect(map.get("a")).toBe("second");
	});

	it("drops the oldest value when it's full", () => {
		map.set("a", "first");
		map.set("b", "second");
		map.set("c", "third");

		expect(map.get("a")).toBeUndefined();
		expect(map.get("b")).toBe("second");
		expect(map.get("c")).toBe("third");
	});

	it("frees expired values that nobody asks for again", () => {
		map.set("a", "first");
		now = 1_000;
		map.set("b", "second");

		expect(map.size).toBe(1);
	});

	it("hands out every current value once", () => {
		map.set("a", "first");
		now = 500;
		map.set("b", "second");
		now = 1_000;

		expect(map.takeAll()).toEqual(["second"]);
		expect(map.takeAll()).toEqual([]);
		expect(map.size).toBe(0);
	});

	it("forgets a deleted value", () => {
		map.set("a", "first");
		map.delete("a");

		expect(map.get("a")).toBeUndefined();
	});
});
