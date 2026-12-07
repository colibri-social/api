import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMAND_FALL_DELAY_MS, DemandTracker, NO_DEMAND, topSpatialLayer } from "./demand.js";

describe("topSpatialLayer", () => {
	it("counts simulcast encodings", () => {
		expect(topSpatialLayer({ encodings: [{}, {}, {}] })).toBe(2);
	});

	it("reads the spatial layers of an SVC encoding", () => {
		expect(topSpatialLayer({ encodings: [{ scalabilityMode: "L2T3_KEY" }] })).toBe(1);
		expect(topSpatialLayer({ encodings: [{ scalabilityMode: "L1T3" }] })).toBe(0);
	});

	it("treats a producer without encodings as one layer", () => {
		expect(topSpatialLayer({})).toBe(0);
	});
});

describe("DemandTracker", () => {
	let watched: number | undefined;
	let reports: Array<[string, number]>;
	let tracker: DemandTracker;

	beforeEach(() => {
		vi.useFakeTimers();

		watched = undefined;
		reports = [];

		tracker = new DemandTracker(
			() => watched,
			(producerId, layer) => reports.push([producerId, layer]),
		);
	});

	afterEach(() => {
		tracker.close();
		vi.useRealTimers();
	});

	it("reports no demand once a new producer stays unwatched", () => {
		tracker.track("p", 1);

		expect(reports).toEqual([]);

		vi.advanceTimersByTime(DEMAND_FALL_DELAY_MS);

		expect(reports).toEqual([["p", NO_DEMAND]]);
	});

	it("stays silent when a viewer takes the top layer in time", () => {
		tracker.track("p", 1);
		watched = 1;
		tracker.refresh("p");
		vi.advanceTimersByTime(DEMAND_FALL_DELAY_MS);

		expect(reports).toEqual([]);
	});

	it("reports a rise at once and a fall after the delay", () => {
		watched = 0;
		tracker.track("p", 1);
		vi.advanceTimersByTime(DEMAND_FALL_DELAY_MS);

		expect(reports).toEqual([["p", 0]]);

		watched = 1;
		tracker.refresh("p");

		expect(reports).toEqual([
			["p", 0],
			["p", 1],
		]);
	});

	it("drops a fall that reverses within the delay", () => {
		watched = 1;
		tracker.track("p", 1);
		watched = undefined;
		tracker.refresh("p");
		vi.advanceTimersByTime(DEMAND_FALL_DELAY_MS - 1);
		watched = 1;
		tracker.refresh("p");
		vi.advanceTimersByTime(DEMAND_FALL_DELAY_MS);

		expect(reports).toEqual([]);
	});

	it("caps a preference at the producer's top layer", () => {
		tracker.track("p", 1);
		vi.advanceTimersByTime(DEMAND_FALL_DELAY_MS);
		watched = Number.MAX_SAFE_INTEGER;
		tracker.refresh("p");

		expect(reports.at(-1)).toEqual(["p", 1]);
	});

	it("names how much of a producer viewers watch", () => {
		watched = 1;
		tracker.track("p", 1);

		expect(tracker.stateOf("p")).toBe("full");

		watched = 0;
		tracker.refresh("p");
		vi.advanceTimersByTime(DEMAND_FALL_DELAY_MS);

		expect(tracker.stateOf("p")).toBe("partial");

		watched = undefined;
		tracker.refresh("p");
		vi.advanceTimersByTime(DEMAND_FALL_DELAY_MS);

		expect(tracker.stateOf("p")).toBe("none");
		expect(tracker.stateOf("unknown")).toBe("full");
	});

	it("reports nothing for a forgotten producer", () => {
		tracker.track("p", 1);
		tracker.forget("p");
		vi.advanceTimersByTime(DEMAND_FALL_DELAY_MS);

		expect(reports).toEqual([]);
	});
});
