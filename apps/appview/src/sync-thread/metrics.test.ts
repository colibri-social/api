import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { samplesOf, setThreadGauges } from "../gauges.js";
import { count, type Instruments, observe, record, useInstruments } from "../metrics.js";
import { applyMetricsReport, type MetricsReport, reportMetrics } from "./metrics.js";

const send = vi.fn<(report: MetricsReport) => void>();

beforeEach(() => {
	send.mockClear();
});

afterEach(() => {
	setThreadGauges({});
});

describe("metrics of the sync thread", () => {
	it("sends counts as sums and every recorded value once", async () => {
		const reporter = reportMetrics(send);

		count("busFrames", { direction: "out" });
		count("busFrames", { direction: "out" }, 2);
		count("busFrames", { direction: "in" });
		record("syncLag", 0.2, { trigger: "notify" });
		record("syncLag", 0.4, { trigger: "notify" });

		await reporter.flush();
		await reporter.stop();

		const [first, last] = send.mock.calls.map(([report]) => report);

		expect(first?.counts).toEqual([
			{ name: "busFrames", value: 3, attributes: { direction: "out" } },
			{ name: "busFrames", value: 1, attributes: { direction: "in" } },
		]);

		expect(first?.records.map(({ value }) => value)).toEqual([0.2, 0.4]);
		expect(last).toMatchObject({ counts: [], records: [] });
	});

	it("sends a report that can cross the thread border", async () => {
		const stopQueue = observe("syncQueue", () => [{ value: 4, attributes: { state: "pending" } }]);
		const reporter = reportMetrics(send);

		await reporter.stop();
		stopQueue();

		const report = structuredClone(send.mock.calls[0]?.[0]);

		expect(report?.gauges.syncQueue).toEqual([{ value: 4, attributes: { state: "pending" } }]);
		expect(report?.gauges.eventLoopLag).toHaveLength(1);
		expect(report?.gauges.processMemory).toHaveLength(3);
	});

	it("adds the report to the metrics of the main thread", async () => {
		const add = vi.fn();
		const recordValue = vi.fn();

		useInstruments({
			counters: { syncFailures: { add } },
			histograms: { syncLag: { record: recordValue } },
		} as unknown as Instruments);

		const stopQueue = observe("syncQueue", () => [{ value: 0, attributes: { state: "pending" } }]);

		applyMetricsReport({
			counts: [{ name: "syncFailures", value: 2, attributes: {} }],
			records: [{ name: "syncLag", value: 0.3, attributes: { trigger: "notify" } }],
			gauges: { syncQueue: [{ value: 9, attributes: { state: "pending" } }] },
		});

		expect(add).toHaveBeenCalledWith(2, {});
		expect(recordValue).toHaveBeenCalledWith(0.3, { trigger: "notify" });

		expect(await samplesOf("syncQueue")).toEqual([
			{ value: 0, attributes: { state: "pending" } },
			{ value: 9, attributes: { state: "pending", thread: "sync" } },
		]);

		setThreadGauges({});

		expect(await samplesOf("syncQueue")).toHaveLength(1);

		stopQueue();
	});
});
