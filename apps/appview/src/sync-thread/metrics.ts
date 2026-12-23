import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Attributes } from "@opentelemetry/api";
import { type GaugeSamples, readGauges, setThreadGauges } from "../gauges.js";
import {
	type CounterName,
	count,
	type HistogramName,
	type Instruments,
	observe,
	record,
	useInstruments,
} from "../metrics.js";
import { heapSamples } from "../runtime-gauges.js";

type Entry<Name> = {
	name: Name;
	value: number;
	attributes: Attributes;
};

export type MetricsReport = {
	counts: Entry<CounterName>[];
	records: Entry<HistogramName>[];
	gauges: GaugeSamples;
};

export type MetricsReporter = {
	flush(): Promise<void>;
	stop(): Promise<void>;
};

const REPORT_INTERVAL_MS = 5_000;

const collectingInstruments = (
	counts: Map<string, Entry<CounterName>>,
	records: Entry<HistogramName>[],
): Instruments => {
	const counterFor = (name: CounterName) => {
		return {
			add: (value: number, attributes: Attributes = {}) => {
				const key = `${name} ${JSON.stringify(attributes)}`;
				const known = counts.get(key);

				if (known) {
					known.value += value;
				} else {
					counts.set(key, { name, value, attributes });
				}
			},
		};
	};

	const histogramFor = (name: HistogramName) => {
		return {
			record: (value: number, attributes: Attributes = {}) => {
				records.push({ name, value, attributes });
			},
		};
	};

	return {
		counters: new Proxy({} as Instruments["counters"], {
			get: (_target, name) => counterFor(name as CounterName),
		}),
		histograms: new Proxy({} as Instruments["histograms"], {
			get: (_target, name) => histogramFor(name as HistogramName),
		}),
	};
};

export const reportMetrics = (
	send: (report: MetricsReport) => void,
	intervalMs = REPORT_INTERVAL_MS,
): MetricsReporter => {
	const counts = new Map<string, Entry<CounterName>>();
	const records: Entry<HistogramName>[] = [];
	const delay = monitorEventLoopDelay({ resolution: 20 });

	useInstruments(collectingInstruments(counts, records));
	delay.enable();

	observe("processMemory", heapSamples);

	observe("eventLoopLag", () => {
		const value = delay.percentile(99) / 1e9;

		delay.reset();

		return [{ value }];
	});

	const flush = async (): Promise<void> => {
		const gauges = await readGauges();

		const report: MetricsReport = {
			counts: [...counts.values()],
			records: [...records],
			gauges,
		};

		counts.clear();
		records.length = 0;
		send(report);
	};

	const timer = setInterval(() => void flush(), intervalMs);

	timer.unref();

	return {
		flush,
		stop: async () => {
			clearInterval(timer);
			delay.disable();
			await flush();
		},
	};
};

export const applyMetricsReport = ({ counts, records, gauges }: MetricsReport): void => {
	for (const { name, value, attributes } of counts) count(name, attributes, value);
	for (const { name, value, attributes } of records) record(name, value, attributes);

	setThreadGauges(gauges);
};
