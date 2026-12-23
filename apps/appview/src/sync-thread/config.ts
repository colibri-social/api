import type { Config } from "../config.js";

type ThreadConfigs = { main: Config; sync: Config };

const halves = (total: number): [number, number] => {
	const sync = Math.max(1, Math.ceil(total / 2));

	return [Math.max(1, total - sync), sync];
};

const splitConnections = (config: Config): ThreadConfigs => {
	const [mainWrites, syncWrites] = halves(
		config.DATABASE_WRITE_MAX_CONNECTIONS ?? config.DATABASE_MAX_CONNECTIONS,
	);

	const [mainReads, syncReads] = halves(config.DATABASE_READ_MAX_CONNECTIONS);

	return {
		main: {
			...config,
			SYNC_WORKER_THREADS: 0,
			DATABASE_WRITE_MAX_CONNECTIONS: mainWrites,
			DATABASE_READ_MAX_CONNECTIONS: mainReads,
		},
		sync: {
			...config,
			DATABASE_WRITE_MAX_CONNECTIONS: syncWrites,
			DATABASE_READ_MAX_CONNECTIONS: syncReads,
		},
	};
};

export const threadConfigs = (config: Config): ThreadConfigs => {
	const canRunThread =
		config.SYNC_THREAD && (config.ROLES.includes("main") || config.ROLES.includes("failover"));

	return canRunThread ? splitConnections(config) : { main: config, sync: config };
};
