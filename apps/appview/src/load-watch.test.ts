import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLoadWatch } from "./load-watch.js";

describe("createLoadWatch", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("reports nothing while the event loop and bus keep up", () => {
		const watch = createLoadWatch({
			busStallMs: () => 0,
			lagMs: () => 20,
			now: Date.now,
		});

		vi.advanceTimersByTime(20_000);

		expect(watch.reasons()).toEqual([]);

		watch.stop();
	});

	it("reports event loop lag after three slow samples and holds it", () => {
		let lag = 2_500;

		const watch = createLoadWatch({
			busStallMs: () => 0,
			lagMs: () => lag,
			now: Date.now,
			holdMs: 30_000,
			warmupMs: 0,
		});

		vi.advanceTimersByTime(10_000);

		expect(watch.reasons()).toEqual([]);

		vi.advanceTimersByTime(5_000);

		expect(watch.reasons()).toEqual(["eventLoop"]);

		lag = 10;
		vi.advanceTimersByTime(25_000);

		expect(watch.reasons()).toEqual(["eventLoop"]);

		vi.advanceTimersByTime(10_000);

		expect(watch.reasons()).toEqual([]);

		watch.stop();
	});

	it("ignores a single slow sample between fast ones", () => {
		const lags = [2_500, 10, 2_500, 10, 2_500, 10];

		const watch = createLoadWatch({
			busStallMs: () => 0,
			lagMs: () => lags.shift() ?? 10,
			now: Date.now,
			warmupMs: 0,
		});

		vi.advanceTimersByTime(30_000);

		expect(watch.reasons()).toEqual([]);

		watch.stop();
	});

	it("ignores event loop lag while the node warms up", () => {
		const watch = createLoadWatch({
			busStallMs: () => 0,
			lagMs: () => 2_500,
			now: Date.now,
			warmupMs: 60_000,
		});

		vi.advanceTimersByTime(55_000);

		expect(watch.reasons()).toEqual([]);

		vi.advanceTimersByTime(20_000);

		expect(watch.reasons()).toEqual(["eventLoop"]);

		watch.stop();
	});

	it("reports a bus that has made no progress past the limit", () => {
		let stalled = 45_000;

		const watch = createLoadWatch({
			busStallMs: () => stalled,
			lagMs: () => 0,
			now: Date.now,
			holdMs: 30_000,
		});

		expect(watch.reasons()).toEqual(["bus"]);

		stalled = 0;
		vi.advanceTimersByTime(31_000);

		expect(watch.reasons()).toEqual([]);

		watch.stop();
	});

	it("hands every slow sample to onLag once the node is warm", () => {
		const lags = [2_500, 1_500, 10, 1_200];
		const seen: number[] = [];

		const watch = createLoadWatch({
			busStallMs: () => 0,
			lagMs: () => lags.shift() ?? 10,
			onLag: (lagMs) => seen.push(lagMs),
			now: Date.now,
			warmupMs: 6_000,
		});

		vi.advanceTimersByTime(25_000);

		expect(seen).toEqual([1_500, 1_200]);

		watch.stop();
	});
});
