import { monitorEventLoopDelay } from "node:perf_hooks";
import { observe } from "./metrics.js";

const SAMPLE_MS = 5_000;

const LAG_LIMIT_MS = 1_000;

const BUS_STALL_LIMIT_MS = 30_000;

const HOLD_MS = 30_000;

const WARMUP_MS = 60_000;

const LAG_SAMPLES = 3;

type DelayHistogram = ReturnType<typeof monitorEventLoopDelay>;

type OverloadReason = "eventLoop" | "bus";

export type LoadWatch = {
	reasons: () => OverloadReason[];
	stop: () => void;
};

export type LoadWatchOptions = {
	busStallMs: () => number;
	lagMs?: () => number;
	onLag?: (lagMs: number) => void;
	now?: () => number;
	sampleMs?: number;
	lagLimitMs?: number;
	busStallLimitMs?: number;
	holdMs?: number;
	warmupMs?: number;
	lagSamples?: number;
};

const histogramLag = (histogram: DelayHistogram) => {
	return () => {
		const lagMs = histogram.percentile(99) / 1e6;

		histogram.reset();

		return lagMs;
	};
};

export const createLoadWatch = ({
	busStallMs,
	lagMs,
	onLag,
	now = Date.now,
	sampleMs = SAMPLE_MS,
	lagLimitMs = LAG_LIMIT_MS,
	busStallLimitMs = BUS_STALL_LIMIT_MS,
	holdMs = HOLD_MS,
	warmupMs = WARMUP_MS,
	lagSamples = LAG_SAMPLES,
}: LoadWatchOptions): LoadWatch => {
	const histogram = lagMs ? null : monitorEventLoopDelay({ resolution: 20 });
	const sampleLag = lagMs ?? histogramLag(histogram as DelayHistogram);
	const warmUntil = now() + warmupMs;
	let lastLagMs = 0;
	let lagStreak = 0;
	let lagUntil = 0;
	let busUntil = 0;

	histogram?.enable();

	const sample = () => {
		const startedAt = now();

		lastLagMs = sampleLag();

		if (startedAt < warmUntil) return;

		lagStreak = lastLagMs >= lagLimitMs ? lagStreak + 1 : 0;

		if (lagStreak >= lagSamples) lagUntil = startedAt + holdMs;
		if (lagStreak > 0) onLag?.(lastLagMs);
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
