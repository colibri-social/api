import { type IntervalHistogram, monitorEventLoopDelay } from "node:perf_hooks";
import { observe } from "./metrics.js";

const SAMPLE_MS = 5_000;

const LAG_LIMIT_MS = 1_000;

const BUS_STALL_LIMIT_MS = 30_000;

const HOLD_MS = 30_000;

type OverloadReason = "eventLoop" | "bus";

export type LoadWatch = {
	reasons: () => OverloadReason[];
	stop: () => void;
};

export type LoadWatchOptions = {
	busStallMs: () => number;
	lagMs?: () => number;
	now?: () => number;
	sampleMs?: number;
	lagLimitMs?: number;
	busStallLimitMs?: number;
	holdMs?: number;
};

const histogramLag = (histogram: IntervalHistogram) => {
	return () => {
		const lagMs = histogram.percentile(99) / 1e6;

		histogram.reset();

		return lagMs;
	};
};

export const createLoadWatch = ({
	busStallMs,
	lagMs,
	now = Date.now,
	sampleMs = SAMPLE_MS,
	lagLimitMs = LAG_LIMIT_MS,
	busStallLimitMs = BUS_STALL_LIMIT_MS,
	holdMs = HOLD_MS,
}: LoadWatchOptions): LoadWatch => {
	const histogram = lagMs ? null : monitorEventLoopDelay({ resolution: 20 });
	const sampleLag = lagMs ?? histogramLag(histogram as IntervalHistogram);
	let lastLagMs = 0;
	let lagUntil = 0;
	let busUntil = 0;

	histogram?.enable();

	const sample = () => {
		const startedAt = now();

		lastLagMs = sampleLag();

		if (lastLagMs >= lagLimitMs) lagUntil = startedAt + holdMs;
	};

	const sampling = setInterval(sample, sampleMs);

	sampling.unref?.();

	const stopGauge = observe("eventLoopLag", () => [{ value: lastLagMs / 1000 }]);

	return {
		reasons: () => {
			const at = now();
			const reasons: OverloadReason[] = [];

			if (busStallMs() >= busStallLimitMs) busUntil = at + holdMs;
			if (at < lagUntil) reasons.push("eventLoop");
			if (at < busUntil) reasons.push("bus");

			return reasons;
		},
		stop: () => {
			clearInterval(sampling);
			histogram?.disable();
			stopGauge();
		},
	};
};
