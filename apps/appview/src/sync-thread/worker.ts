import { parentPort, workerData } from "node:worker_threads";
import { type SyncRuntimeOptions, startSyncRuntime } from "./runtime.js";

if (!parentPort) throw new Error("the sync worker can only run on a worker thread");

await startSyncRuntime(workerData as SyncRuntimeOptions, parentPort);
