import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHistoryChanges, type HistoryRange } from "./history-changes.js";

const GENERAL = "ats://did:plc:community/social.colibri.beta.channel.text/3lkgeneral0000";
const RANDOM = "ats://did:plc:community/social.colibri.beta.channel.text/3lkrandom00000";

const harness = () => {
	const published: [string, HistoryRange][] = [];

	const changes = createHistoryChanges((space, range) => {
		published.push([space, range]);
	}, 5_000);

	return { changes, published };
};

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("createHistoryChanges", () => {
	it("reports many messages as one range", () => {
		const { changes, published } = harness();

		for (const rkey of ["3lkb", "3lka", "3lkd", "3lkc"]) changes.add(GENERAL, rkey);

		expect(published).toEqual([]);

		vi.advanceTimersByTime(5_000);

		expect(published).toEqual([[GENERAL, { oldest: "3lka", newest: "3lkd" }]]);
	});

	it("keeps channels apart", () => {
		const { changes, published } = harness();

		changes.add(GENERAL, "3lka");
		changes.add(RANDOM, "3lkb");
		vi.advanceTimersByTime(5_000);

		expect(published).toEqual([
			[GENERAL, { oldest: "3lka", newest: "3lka" }],
			[RANDOM, { oldest: "3lkb", newest: "3lkb" }],
		]);
	});

	it("keeps reporting while messages arrive without a pause", () => {
		const { changes, published } = harness();

		for (let second = 0; second < 15; second += 1) {
			changes.add(GENERAL, `3lk${String(second).padStart(2, "0")}`);
			vi.advanceTimersByTime(1_000);
		}

		expect(published.map(([, range]) => range)).toEqual([
			{ oldest: "3lk00", newest: "3lk04" },
			{ oldest: "3lk05", newest: "3lk09" },
			{ oldest: "3lk10", newest: "3lk14" },
		]);
	});

	it("publishes what is pending on close, and later messages at once", () => {
		const { changes, published } = harness();

		changes.add(GENERAL, "3lka");
		changes.close();
		changes.add(GENERAL, "3lkb");
		vi.advanceTimersByTime(10_000);

		expect(published).toEqual([
			[GENERAL, { oldest: "3lka", newest: "3lka" }],
			[GENERAL, { oldest: "3lkb", newest: "3lkb" }],
		]);
	});
});
