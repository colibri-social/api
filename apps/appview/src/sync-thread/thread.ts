import { Worker } from "node:worker_threads";
import type { AuthzChange } from "@colibri-social/projections";
import type { Logger } from "../logger.js";
import type { SyncControl } from "../sync-control.js";
import type { MainThreadCalls, SyncThreadCalls } from "./calls.js";
import { syncControlOver } from "./control.js";
import { createThreadLink } from "./link.js";
import type { SyncRuntimeOptions } from "./runtime.js";

export type SyncThread = {
	readonly control: SyncControl;
	authzChanged(change: AuthzChange): void;
	credentialsChanged(community: string): void;
	stop(): Promise<void>;
	kill(): Promise<void>;
};

export type SyncThreadOptions = SyncRuntimeOptions & {
	calls: Omit<MainThreadCalls, "ready">;
	log: Pick<Logger, "info" | "warn">;
	onDied: (error: Error) => void;
	entry?: URL;
	stopTimeoutMs?: number;
};

const WORKER_ENTRY = import.meta.url.endsWith(".ts")
	? new URL("./worker.ts", import.meta.url)
	: new URL("./worker.js", import.meta.url);

const STOP_TIMEOUT_MS = 10_000;

export const startSyncThread = ({
	config,
	nodeId,
	calls,
	log,
	onDied,
	entry = WORKER_ENTRY,
	stopTimeoutMs = STOP_TIMEOUT_MS,
}: SyncThreadOptions): SyncThread => {
	const startedAt = Date.now();
	const workerData: SyncRuntimeOptions = { config, nodeId };
	const worker = new Worker(entry, { workerData });
	let failure: Error | null = null;
	let ending = false;

	const handlers: MainThreadCalls = {
		...calls,
		ready: () => log.info({ tookMs: Date.now() - startedAt }, "syncThread.ready"),
	};

	const link = createThreadLink<SyncThreadCalls>(worker, handlers, log);

	worker.on("error", (error: Error) => {
		failure = error;
	});

	worker.on("exit", (code) => {
		link.close();

		if (!ending) onDied(failure ?? new Error(`the sync thread exited with code ${code}`));
	});

	const kill = async (): Promise<void> => {
		ending = true;
		link.close();
		await worker.terminate();
	};

	return {
		control: syncControlOver(link),
		authzChanged: (change) => link.send("authzChanged", change),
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
