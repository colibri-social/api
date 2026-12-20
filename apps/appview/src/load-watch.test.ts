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

	it("reports event loop lag and holds it after the lag clears", () => {
		let lag = 2_500;

		const watch = createLoadWatch({
			busStallMs: () => 0,
			lagMs: () => lag,
			now: Date.now,
			holdMs: 30_000,
		});

		vi.advanceTimersByTime(5_000);

		expect(watch.reasons()).toEqual(["eventLoop"]);

		lag = 10;
		vi.advanceTimersByTime(25_000);

		expect(watch.reasons()).toEqual(["eventLoop"]);

		vi.advanceTimersByTime(10_000);

		expect(watch.reasons()).toEqual([]);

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
});
