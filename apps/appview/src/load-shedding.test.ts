import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startLoadShedding } from "./load-shedding.js";

type Reason = "eventLoop" | "bus";

const setup = (peers = true) => {
	const state = { reasons: [] as Reason[] };

	const events = {
		shedLoad: vi.fn(),
		stopShedding: vi.fn(),
		connectionCount: 3,
	};

	const log = { info: vi.fn(), warn: vi.fn() };

	const stop = startLoadShedding({
		watch: { reasons: () => state.reasons },
		events,
		peers: async () => peers,
		log,
		now: () => 1_000,
		checkMs: 5_000,
		avoidMs: 120_000,
	});

	return { state, events, log, stop };
};

describe("startLoadShedding", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("moves sockets off once per overload and takes them again after it", async () => {
		const { state, events, log, stop } = setup();

		state.reasons = ["eventLoop"];
		await vi.advanceTimersByTimeAsync(15_000);

		expect(events.shedLoad).toHaveBeenCalledTimes(1);
		expect(events.shedLoad).toHaveBeenCalledWith(new Date(121_000));

		expect(log.warn).toHaveBeenCalledWith(
			{ reasons: ["eventLoop"], connections: 3 },
			"load.shedding",
		);

		state.reasons = [];
		await vi.advanceTimersByTimeAsync(5_000);

		expect(events.stopShedding).toHaveBeenCalledTimes(1);
		expect(log.info).toHaveBeenCalledWith({}, "load.recovered");

		stop();
	});

	it("keeps its sockets when no other node is up", async () => {
		const { state, events, stop } = setup(false);

		state.reasons = ["bus"];
		await vi.advanceTimersByTimeAsync(10_000);

		expect(events.shedLoad).not.toHaveBeenCalled();

		stop();
	});
});
