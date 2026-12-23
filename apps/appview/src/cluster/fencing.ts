import {
	formatPostgresUrl,
	type HostProbe,
	hostUrls,
	parsePostgresUrl,
	pickPrimary,
	probeHost,
	writable,
} from "@colibri-social/appview-db";
import type { Logger } from "../logger.js";
import { fenceHost, witnessesOf } from "./failover.js";
import type { NodeRow } from "./registry.js";

export const FENCE_CHECK_MS = 15_000;

const PRIMARY_CHECK_TTL_MS = 5_000;

const REJOIN_COOLDOWN_MS = 30 * 60_000;

export type FencingDeps = {
	nodeId: string;
	localUrl: string;
	databaseUrl: string;
	ownTailnetHost: string;
	isMain: () => boolean;
	nodes: () => Promise<NodeRow[]>;
	rejoin?: (node: NodeRow | null, primaryHosts: string[]) => Promise<boolean>;
	probe?: (url: string) => Promise<HostProbe>;
	fence?: (url: string) => Promise<void>;
	log: Pick<Logger, "info" | "warn" | "error">;
	now?: () => number;
};

export type PrimaryCheckDeps = {
	nodeId: string;
	databaseUrl: string;
	primaryUrl: () => Promise<string | null>;
	nodes: () => Promise<NodeRow[]>;
	probe?: (url: string) => Promise<HostProbe>;
	now?: () => number;
};

export type FenceOutcome = "healthy" | "fenced" | "rejoining" | "waiting";

const hostOf = (url: string): string => {
	return parsePostgresUrl(url).hosts[0]?.host ?? "";
};

export const stale = (local: HostProbe, primary: HostProbe | null): boolean => {
	return local.reachable && !local.recovery && primary !== null && primary.epoch > local.epoch;
};

export const nodeDatabaseUrl = (databaseUrl: string, node: NodeRow): string => {
	const parts = parsePostgresUrl(databaseUrl);

	return formatPostgresUrl({
		...parts,
		hosts: [{ host: new URL(node.tailnetUrl).hostname, port: 5432 }],
	});
};

export const createPrimaryCheck = (deps: PrimaryCheckDeps): (() => Promise<boolean>) => {
	const now = deps.now ?? Date.now;
	const probe = deps.probe ?? probeHost;
	let latest: { at: number; answer: Promise<boolean> } | null = null;

	const check = async (): Promise<boolean> => {
		const url = await deps.primaryUrl();

		if (!url) return false;

		const nodes = await deps.nodes();

		const peers = nodes
			.filter(
				(node) =>
					node.id !== deps.nodeId && node.state !== "retired" && node.state !== "maintenance",
			)
			.map((node) => nodeDatabaseUrl(deps.databaseUrl, node))
			.filter((peer) => hostOf(peer) !== hostOf(url));

		const others = hostUrls(deps.databaseUrl).filter((other) => hostOf(other) !== hostOf(url));

		const [current, ...answers] = await Promise.all(
			[url, ...new Set([...peers, ...others])].map((one) => probe(one)),
		);

		if (!current || !writable(current)) return false;
		if (answers.some((answer) => answer.reachable && answer.epoch > current.epoch)) return false;
		if (witnessesOf(nodes, deps.nodeId).length === 0) return true;

		return answers.some((answer) => answer.reachable && peers.includes(answer.url));
	};

	return () => {
		if (!latest || now() - latest.at >= PRIMARY_CHECK_TTL_MS) {
			latest = { at: now(), answer: check().catch(() => false) };
		}

		return latest.answer;
	};
};

export const createFencing = (deps: FencingDeps) => {
	const now = deps.now ?? Date.now;
	const probe = deps.probe ?? probeHost;
	const fence = deps.fence ?? fenceHost;
	const rejoinedAt = new Map<string, number>();
	const localHost = hostOf(deps.localUrl);

	const remoteHosts = parsePostgresUrl(deps.databaseUrl)
		.hosts.map((entry) => entry.host)
		.filter((host) => host !== localHost);

	const due = (key: string): boolean => {
		const last = rejoinedAt.get(key);

		return last === undefined || now() - last >= REJOIN_COOLDOWN_MS;
	};

	const peerUrls = async (): Promise<string[]> => {
		const nodes = await deps.nodes().catch(() => []);

		return nodes
			.filter(
				(node) =>
					node.id !== deps.nodeId &&
					node.state !== "retired" &&
					(node.roles.includes("main") || node.roles.includes("failover")),
			)
			.map((node) => nodeDatabaseUrl(deps.databaseUrl, node));
	};

	const primaryOf = async (): Promise<HostProbe | null> => {
		const urls = new Set([...hostUrls(deps.databaseUrl), ...(await peerUrls())]);

		return pickPrimary(await Promise.all([...urls].map((url) => probe(url))));
	};

	const checkSelf = async (primary: HostProbe | null): Promise<FenceOutcome> => {
		const local = await probe(deps.localUrl);

		if (!stale(local, primary)) {
			return "healthy";
		}

		if (!local.readOnly) {
			await fence(deps.localUrl);
			deps.log.warn({ localEpoch: local.epoch, primaryEpoch: primary?.epoch }, "failover.fenced");
		}

		const primaryHosts = [...new Set([primary ? hostOf(primary.url) : "", ...remoteHosts])].filter(
			(host) => host !== "" && host !== localHost,
		);

		if (!deps.rejoin || !due(deps.nodeId) || primaryHosts.length === 0) {
			return "fenced";
		}

		rejoinedAt.set(deps.nodeId, now());
		deps.log.warn({ primaryHosts }, "failover.rejoiningSelf");

		return (await deps.rejoin(null, primaryHosts)) ? "rejoining" : "fenced";
	};

	const sweep = async (primary: HostProbe | null): Promise<void> => {
		if (!deps.isMain() || !deps.rejoin || !primary) {
			return;
		}

		const capable = (await deps.nodes()).filter(
			(node) =>
				node.id !== deps.nodeId &&
				node.state !== "retired" &&
				(node.roles.includes("main") || node.roles.includes("failover")),
		);

		for (const node of capable) {
			const url = nodeDatabaseUrl(deps.databaseUrl, node);
			const remote = await probe(url);

			if (!stale(remote, primary) || !due(node.id)) continue;

			if (!remote.readOnly) await fence(url).catch(() => undefined);

			rejoinedAt.set(node.id, now());
			deps.log.warn({ node: node.id }, "failover.rejoiningNode");

			const hosts = parsePostgresUrl(deps.databaseUrl).hosts.map((entry) =>
				entry.host === localHost ? deps.ownTailnetHost : entry.host,
			);

			await deps.rejoin(
				node,
				hosts.filter((host) => host !== new URL(node.tailnetUrl).hostname),
			);
		}
	};

	return {
		behind: async (): Promise<boolean> => {
			const primary = await primaryOf();

			return stale(await probe(deps.localUrl), primary);
		},
		tick: async (): Promise<FenceOutcome> => {
			const primary = await primaryOf();
			const outcome = await checkSelf(primary);

			await sweep(primary).catch((error: unknown) => {
				deps.log.warn({ err: error }, "failover.sweepFailed");
			});

			return primary ? outcome : "waiting";
		},
	};
};
