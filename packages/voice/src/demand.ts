import type { RtpParameters } from "mediasoup/types";

export type DemandReader = (producerId: string) => number | undefined;

export type DemandReporter = (producerId: string, maxSpatialLayer: number) => void;

export type DemandState = "none" | "partial" | "full";

type TrackedDemand = {
	top: number;
	reported: number;
	fall: ReturnType<typeof setTimeout> | null;
};

export const NO_DEMAND = -1;

export const DEMAND_FALL_DELAY_MS = 2_000;

export function topSpatialLayer(rtpParameters: Pick<RtpParameters, "encodings">): number {
	const encodings = rtpParameters.encodings ?? [];
	const match = encodings[0]?.scalabilityMode?.match(/^[LS](\d+)T\d+/);
	const svcLayers = match ? Number(match[1]) : 1;

	return Math.max(encodings.length, svcLayers, 1) - 1;
}

export class DemandTracker {
	private readonly tracked = new Map<string, TrackedDemand>();
	private readonly read: DemandReader;
	private readonly report: DemandReporter;
	private readonly fallDelayMs: number;

	constructor(read: DemandReader, report: DemandReporter, fallDelayMs = DEMAND_FALL_DELAY_MS) {
		this.read = read;
		this.report = report;
		this.fallDelayMs = fallDelayMs;
	}

	track(producerId: string, top: number): void {
		this.tracked.set(producerId, { top, reported: top, fall: null });
		this.refresh(producerId);
	}

	refresh(producerId: string): void {
		const entry = this.tracked.get(producerId);

		if (!entry) return;

		const wanted = this.wanted(producerId, entry);

		if (wanted >= entry.reported) {
			this.cancelFall(entry);

			if (wanted > entry.reported) this.settle(producerId, entry, wanted);

			return;
		}

		if (entry.fall) return;

		entry.fall = setTimeout(() => {
			entry.fall = null;

			const settled = this.wanted(producerId, entry);

			if (settled !== entry.reported) this.settle(producerId, entry, settled);
		}, this.fallDelayMs);
	}

	stateOf(producerId: string): DemandState {
		const entry = this.tracked.get(producerId);

		if (!entry || entry.reported >= entry.top) return "full";

		return entry.reported <= NO_DEMAND ? "none" : "partial";
	}

	forget(producerId: string): void {
		const entry = this.tracked.get(producerId);

		if (entry) this.cancelFall(entry);

		this.tracked.delete(producerId);
	}

	close(): void {
		for (const entry of this.tracked.values()) {
			this.cancelFall(entry);
		}

		this.tracked.clear();
	}

	private wanted(producerId: string, entry: TrackedDemand): number {
		const layer = this.read(producerId);

		return layer === undefined ? NO_DEMAND : Math.min(Math.max(layer, 0), entry.top);
	}

	private settle(producerId: string, entry: TrackedDemand, layer: number): void {
		entry.reported = layer;
		this.report(producerId, layer);
	}

	private cancelFall(entry: TrackedDemand): void {
		if (entry.fall) clearTimeout(entry.fall);

		entry.fall = null;
	}
}
