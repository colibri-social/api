import type { Profiler } from "node:inspector/promises";
import { describe, expect, it, vi } from "vitest";
import { captureProfile, createStallProfiler, summarizeProfile } from "./stall-profiler.js";

const frame = (functionName: string, url = "", lineNumber = 0) => {
	return { functionName, url, lineNumber, scriptId: "1", columnNumber: 0 };
};

const profile: Profiler.Profile = {
	startTime: 0,
	endTime: 100_000,
	nodes: [
		{ id: 1, callFrame: frame("(root)"), children: [2, 5] },
		{ id: 2, callFrame: frame("serve", "file:///app/apps/appview/dist/a.js", 9), children: [3] },
		{
			id: 3,
			callFrame: frame("walk", "file:///app/node_modules/.pnpm/x@1/node_modules/x/i.js", 4),
			children: [4],
		},
		{
			id: 4,
			callFrame: frame("walk", "file:///app/node_modules/.pnpm/x@1/node_modules/x/i.js", 4),
		},
		{ id: 5, callFrame: frame("(idle)") },
	],
	samples: [2, 3, 4, 5, 5],
	timeDeltas: [0, 10_000, 20_000, 30_000, 40_000],
};

describe("summarizeProfile", () => {
	it("adds up time per function and leaves idle time out", () => {
		expect(summarizeProfile(profile)).toEqual({
			profiledMs: 100,
			busyMs: 60,
			self: [
				{ at: "walk x/i.js:5", ms: 50 },
				{ at: "serve apps/appview/dist/a.js:10", ms: 10 },
			],
			total: [
				{ at: "serve apps/appview/dist/a.js:10", ms: 60 },
				{ at: "walk x/i.js:5", ms: 50 },
			],
		});
	});
});

describe("captureProfile", () => {
	it("finds the function that blocks the event loop", async () => {
		const blockTheLoop = () => {
			const until = performance.now() + 150;
			let turns = 0;

			while (performance.now() < until) turns += 1;

			return turns;
		};

		const capturing = captureProfile(300);

		setTimeout(blockTheLoop, 50);

		const summary = summarizeProfile(await capturing);

		expect(summary.total.some(({ at }) => at.startsWith("blockTheLoop "))).toBe(true);
	});
});

describe("createStallProfiler", () => {
	it("profiles once, then waits for the cooldown", async () => {
		let now = 1_000;

		const warn = vi.fn();
		const capture = vi.fn(async () => profile);

		const profiler = createStallProfiler({
			log: { warn },
			capture,
			now: () => now,
			durationMs: 10,
			cooldownMs: 1_000,
		});

		await profiler.record(1_234.5);
		await profiler.record(2_000);

		expect(capture).toHaveBeenCalledTimes(1);

		expect(warn).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ lagMs: 1_235, busyMs: 60 }),
			"load.stallProfile",
		);

		now += 1_010;
		await profiler.record(2_000);

		expect(capture).toHaveBeenCalledTimes(2);
	});

	it("logs a failed capture", async () => {
		const warn = vi.fn();
		const err = new Error("no inspector");

		const profiler = createStallProfiler({
			log: { warn },
			capture: async () => {
				throw err;
			},
		});

		await profiler.record(1_000);

		expect(warn).toHaveBeenCalledExactlyOnceWith({ err }, "load.stallProfileFailed");
	});
});
