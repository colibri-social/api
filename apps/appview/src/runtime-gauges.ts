import type { Database } from "@colibri-social/appview-db";
import type { Sample } from "./gauges.js";
import { observe } from "./metrics.js";

export const observeDatabasePools = (database: Pick<Database, "poolStats">): void => {
	observe("dbPoolClients", () => {
		return database.poolStats().flatMap(({ pool, total, idle, waiting }) => [
			{ value: total, attributes: { pool, state: "total" } },
			{ value: idle, attributes: { pool, state: "idle" } },
			{ value: waiting, attributes: { pool, state: "waiting" } },
		]);
	});
};

export const heapSamples = (): Sample[] => {
	const usage = process.memoryUsage();

	return [
		{ value: usage.heapUsed, attributes: { kind: "heap_used" } },
		{ value: usage.heapTotal, attributes: { kind: "heap_total" } },
		{ value: usage.external, attributes: { kind: "external" } },
	];
};
