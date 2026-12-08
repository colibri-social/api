import { describe, expect, it } from "vitest";
import { burstWindows } from "./rate-limit-config.js";

describe("burstWindows", () => {
	it("reads channel, Space and global limits per window", () => {
		expect(
			burstWindows("1s:1/1/1").parse("1s:5/8/10,30s:30/50/80,2m:45/80/120,1h:600/1000/1500"),
		).toEqual([
			{ ms: 1000, channel: 5, space: 8, global: 10 },
			{ ms: 30_000, channel: 30, space: 50, global: 80 },
			{ ms: 120_000, channel: 45, space: 80, global: 120 },
			{ ms: 3_600_000, channel: 600, space: 1000, global: 1500 },
		]);
	});

	it("falls back to the default and turns limits off with off", () => {
		expect(burstWindows("1s:1/2/3").parse(undefined)).toEqual([
			{ ms: 1000, channel: 1, space: 2, global: 3 },
		]);

		expect(burstWindows("1s:1/2/3").parse("off")).toEqual([]);
	});

	it("rejects a malformed window", () => {
		expect(burstWindows("1s:1/2/3").safeParse("1s:5/8").success).toBe(false);
	});
});
