import { getHeapStatistics } from "node:v8";
import { Worker } from "node:worker_threads";
import type { AuthzChange } from "@colibri-social/projections";
import { setThreadGauges } from "../gauges.js";
import type { Logger } from "../logger.js";
import type { SyncControl } from "../sync-control.js";
import type { MainThreadCalls, SyncThreadCalls } from "./calls.js";
import { syncControlOver } from "./control.js";
import { createThreadLink } from "./link.js";
import { applyMetricsReport } from "./metrics.js";
import type { SyncRuntimeOptions } from "./runtime.js";

export type SyncThread = {
	readonly control: SyncControl;
	authzChanged(change: AuthzChange): void;
	blocklistChanged(): void;
	credentialsChanged(community: string): void;
	stop(): Promise<void>;
	kill(): Promise<void>;
};

export type SyncThreadOptions = SyncRuntimeOptions & {
	calls: Omit<MainThreadCalls, "ready" | "metrics">;
	log: Pick<Logger, "info" | "warn">;
	onDied: (error: Error) => void;
	entry?: URL;
	stopTimeoutMs?: number;
	pingIntervalMs?: number;
};

const WORKER_ENTRY = import.meta.url.endsWith(".ts")
	? new URL("./worker.ts", import.meta.url)
	: new URL("./worker.js", import.meta.url);

const YOUNG_GENERATION_MB = 16;
const STOP_TIMEOUT_MS = 10_000;
const PING_INTERVAL_MS = 5_000;
const MAX_UNANSWERED_PINGS = 12;

const defaultHeapMb = (): number => {
	return Math.round(getHeapStatistics().heap_size_limit / 2 / 1024 / 1024);
};

export const startSyncThread = ({
	config,
	nodeId,
	calls,
	log,
	onDied,
	entry = WORKER_ENTRY,
	stopTimeoutMs = STOP_TIMEOUT_MS,
	pingIntervalMs = PING_INTERVAL_MS,
}: SyncThreadOptions): SyncThread => {
	const startedAt = Date.now();
	const workerData: SyncRuntimeOptions = { config, nodeId };

	const worker = new Worker(entry, {
		workerData,
		resourceLimits: {
			maxOldGenerationSizeMb: config.SYNC_THREAD_HEAP_MB ?? defaultHeapMb(),
			maxYoungGenerationSizeMb: YOUNG_GENERATION_MB,
		},
	});

	let failure: Error | null = null;
	let ending = false;

	const handlers: MainThreadCalls = {
		...calls,
		ready: () => log.info({ tookMs: Date.now() - startedAt }, "syncThread.ready"),
		metrics: applyMetricsReport,
	};

	const link = createThreadLink<SyncThreadCalls>(worker, handlers, log);

	const silenceMs = pingIntervalMs * MAX_UNANSWERED_PINGS;
	let unanswered = 0;

	const pings = setInterval(() => {
		if (unanswered >= MAX_UNANSWERED_PINGS) {
			clearInterval(pings);
			failure = new Error(`the sync thread didn't answer for ${silenceMs} ms`);
			void worker.terminate();

			return;
		}

		unanswered += 1;

		void link.request("ping", [], silenceMs).then(
			() => {
				unanswered = 0;
			},
			() => {},
		);
	}, pingIntervalMs);

	pings.unref();

	worker.on("error", (error: Error) => {
		failure = error;
	});

	worker.on("exit", (code) => {
		clearInterval(pings);
		link.close();
		setThreadGauges({});

		if (!ending) onDied(failure ?? new Error(`the sync thread exited with code ${code}`));
	});

	const kill = async (): Promise<void> => {
		ending = true;
		clearInterval(pings);
		link.close();
		await worker.terminate();
	};

	return {
		control: syncControlOver(link),
		authzChanged: (change) => link.send("authzChanged", change),
		blocklistChanged: () => link.send("blocklistChanged"),
		credentialsChanged: (community) => link.send("credentialsChanged", community),
		stop: async () => {
			ending = true;

			await link
				.request("stop", [], stopTimeoutMs)
				.catch((error: unknown) => log.warn({ err: error }, "syncThread.stopFailed"));

			await kill();
		},
		kill,
	};
};
