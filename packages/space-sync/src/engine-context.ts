import type { EngineLog, SyncEngineOptions } from "./engine-options.js";
import type { SyncEvents } from "./types.js";

export type EngineContext = {
	options: SyncEngineOptions;
	now: () => Date;
	log: EngineLog;
	emit: <K extends keyof SyncEvents>(event: K, ...args: Parameters<SyncEvents[K]>) => void;
	isPaused: () => boolean;
	dropSpace: (space: string) => Promise<void>;
	removeRepo: (space: string, author: string) => Promise<void>;
	forgetRepo: (space: string, author: string) => void;
};
