import type { LoadWatch } from "./load-watch.js";
import type { EventServer } from "./ws/events.js";

const CHECK_MS = 5_000;

const AVOID_MS = 120_000;

type LoadSheddingLog = {
	info: (detail: Record<string, unknown>, event: string) => void;
	warn: (detail: Record<string, unknown>, event: string) => void;
};

export type LoadSheddingOptions = {
	watch: Pick<LoadWatch, "reasons">;
	events: Pick<EventServer, "shedLoad" | "stopShedding" | "connectionCount">;
	peers: () => Promise<boolean>;
	log: LoadSheddingLog;
	now?: () => number;
	checkMs?: number;
	avoidMs?: number;
};

export const startLoadShedding = ({
	watch,
	events,
	peers,
	log,
	now = Date.now,
	checkMs = CHECK_MS,
	avoidMs = AVOID_MS,
}: LoadSheddingOptions): (() => void) => {
	let shedding = false;
	let checking = false;

	const check = async () => {
		const reasons = watch.reasons();

		if (reasons.length === 0) {
			if (!shedding) return;

			shedding = false;
			events.stopShedding();
			log.info({}, "load.recovered");

			return;
		}

		if (shedding || !(await peers())) return;

		shedding = true;
		events.shedLoad(new Date(now() + avoidMs));
		log.warn({ reasons, connections: events.connectionCount }, "load.shedding");
	};

	const tick = () => {
		if (checking) return;

		checking = true;

		void check()
			.catch((error: unknown) => log.warn({ err: error }, "load.checkFailed"))
			.finally(() => {
				checking = false;
			});
	};

	const timer = setInterval(tick, checkMs);

	timer.unref?.();

	return () => {
		clearInterval(timer);
	};
};
