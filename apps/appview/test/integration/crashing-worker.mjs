import { BroadcastChannel } from "node:worker_threads";

const crashes = new BroadcastChannel("crash-sync-worker");

crashes.onmessage = () => {
	setImmediate(() => {
		throw new Error("crashed on request");
	});
};

await import("../../dist/sync-thread/worker.js");
