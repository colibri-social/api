import { randomUUID } from "node:crypto";
import { parseEnv } from "node:util";
import {
	BACKUP_TYPES,
	type BackupType,
	type ClusterOrder,
	type ConfigStore,
	capableNodes,
	type DatabaseStatus,
	formatBytes,
	isSharedKey,
	missingDatabaseHost,
	NODE_ROLES,
	type NodeRow,
	type OrderResult,
	type Registry,
	switchoverChecks,
} from "@colibri-social/appview/cluster";
import type { NodeRole, PeerStore } from "@colibri-social/appview-db";
import type { ConfirmRequest } from "./confirm.js";
import type { ParkedHosts } from "./parked-hosts.js";

export type Admin = {
	registry: Registry;
	config: ConfigStore;
	peers: PeerStore;
	parkedHosts: ParkedHosts;
	sendOrder: (order: ClusterOrder) => Promise<OrderResult>;
	setRolloutPaused: (paused: boolean) => Promise<void>;
	readFile: (path: string) => Promise<string>;
	confirm: (request: ConfirmRequest) => Promise<void>;
	databaseStatus: () => Promise<DatabaseStatus>;
	sleep: (ms: number) => Promise<void>;
	now: () => Date;
	print: (line: string) => void;
};

const SWITCHOVER_POLL_MS = 5_000;

const SWITCHOVER_WAIT_MS = 15 * 60_000;

const MAIN_HANDOVER_WAIT_MS = 2 * 60_000;

export class UsageError extends Error {}

export class RefusedError extends Error {}

const NODE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

export const parseRoles = (value: string): NodeRole[] => {
	const roles = [
		...new Set(
			value
				.split(",")
				.map((role) => role.trim())
				.filter(Boolean),
		),
	];

	const unknown = roles.filter((role) => !(NODE_ROLES as readonly string[]).includes(role));

	if (roles.length === 0 || unknown.length > 0) {
		throw new UsageError(
			`unknown role ${unknown.join(", ") || "(none)"}, expected any of ${NODE_ROLES.join(", ")}`,
		);
	}

	return roles as NodeRole[];
};

export const parseGrace = (value: string): number => {
	const match = /^(\d+(?:\.\d+)?)(s|m|h)?$/.exec(value.trim());

	if (!match) {
		throw new UsageError(`${value} is not a duration such as 90s, 15m or 2h`);
	}

	const amount = Number(match[1]);

	switch (match[2]) {
		case "s":
			return amount / 60;
		case "h":
			return amount * 60;
		default:
			return amount;
	}
};

const age = (since: string | null, now: Date): string => {
	if (!since) {
		return "never";
	}

	const seconds = Math.max(0, Math.round((now.getTime() - new Date(since).getTime()) / 1000));

	if (seconds < 120) {
		return `${seconds}s ago`;
	}

	return seconds < 7200 ? `${Math.round(seconds / 60)}m ago` : `${Math.round(seconds / 3600)}h ago`;
};

export const formatTable = (rows: readonly (readonly string[])[]): string[] => {
	const widths = rows[0]?.map((_, column) =>
		Math.max(...rows.map((row) => (row[column] ?? "").length)),
	);

	return rows.map((row) =>
		row
			.map((cell, column) => cell.padEnd(widths?.[column] ?? 0))
			.join("  ")
			.trimEnd(),
	);
};

export const nodeList = async (admin: Admin): Promise<void> => {
	const [nodes, main] = await Promise.all([admin.registry.list(), admin.registry.mainNode()]);

	if (nodes.length === 0) {
		admin.print("No nodes are registered.");

		return;
	}

	const now = admin.now();

	const rows = nodes.map((node: NodeRow) => [
		node.id === main?.id ? `${node.id} *` : node.id,
		node.region,
		node.location ?? "-",
		node.roles.join(","),
		node.state,
		age(node.heartbeatAt, now),
		String(node.connections),
		String(node.activeCalls),
		node.version || "-",
	]);

	for (const line of formatTable([
		["NODE", "REGION", "LOCATION", "ROLES", "STATE", "HEARTBEAT", "SOCKETS", "CALLS", "VERSION"],
		...rows,
	])) {
		admin.print(line);
	}

	admin.print("");
	admin.print("* holds the main role");

	if (await admin.registry.networkParked()) {
		admin.print("The network is down for maintenance. colibri-admin network up brings it back.");
	}
};

const runOrder = async (admin: Admin, order: ClusterOrder): Promise<void> => {
	const result = await admin.sendOrder(order);

	if (!result.ok) {
		throw new RefusedError(result.message);
	}

	admin.print(result.message);
};

export const nodeAdd = async (
	admin: Admin,
	options: {
		id: string;
		region: string;
		roles: string;
		location?: string;
		publicUrl?: string;
		ip?: string;
		workers?: string;
	},
): Promise<void> => {
	if (options.ip && !options.publicUrl) {
		throw new UsageError("provisioning with --ip needs --public-url");
	}

	if (!NODE_ID.test(options.id)) {
		throw new UsageError(
			`${options.id} is not a node ID. Use lowercase letters, digits and dashes`,
		);
	}

	const roles = parseRoles(options.roles);
	const existing = await admin.registry.node(options.id);

	if (existing && existing.state !== "retired") {
		throw new RefusedError(`${options.id} is already registered and ${existing.state}`);
	}

	const token = await admin.registry.createJoinToken({
		id: options.id,
		region: options.region,
		roles,
		location: options.location,
	});

	if (options.ip && options.publicUrl) {
		const workers = options.workers === undefined ? undefined : Number(options.workers);

		if (workers !== undefined && (!Number.isInteger(workers) || workers < 1)) {
			throw new UsageError(`${options.workers} is not a worker count`);
		}

		await runOrder(admin, {
			kind: "provision",
			id: randomUUID(),
			node: options.id,
			ip: options.ip,
			region: options.region,
			roles,
			publicUrl: options.publicUrl,
			joinToken: token,
			...(workers === undefined ? {} : { workers }),
		});

		return;
	}

	const main = await admin.registry.mainNode();

	admin.print(`Join token for ${options.id}, valid for one hour and usable once:`);
	admin.print("");
	admin.print(`MAIN_NODE_URL=${main?.tailnetUrl ?? "<tailnet URL of the main node>"}`);
	admin.print(`CLUSTER_JOIN_TOKEN=${token}`);
	admin.print(`NODE_PUBLIC_URL=${options.publicUrl ?? "<public URL of the new node>"}`);
	admin.print("NODE_TAILNET_URL=<tailnet URL of the new node, on CLUSTER_PORT>");
	admin.print("");
	admin.print("The node gets its ID, region, roles and the shared settings from the main node.");
};

export const nodeLocation = async (
	admin: Admin,
	id: string,
	location: string | undefined,
): Promise<void> => {
	if (!(await admin.registry.setLocation(id, location ?? null))) {
		throw new RefusedError(`no node is called ${id}`);
	}

	admin.print(
		location?.trim()
			? `${id} shows as ${location.trim()} on the status page within a minute.`
			: `${id} shows as ${id} on the status page within a minute.`,
	);
};

const requireNode = async (admin: Admin, id: string): Promise<NodeRow> => {
	const node = await admin.registry.node(id);

	if (!node) {
		throw new RefusedError(`no node is called ${id}`);
	}

	return node;
};

const clientsOf = (node: NodeRow): string => {
	return `${node.id} has ${node.connections} open sockets and ${node.activeCalls} calls`;
};

export const nodeShutdown = async (
	admin: Admin,
	options: {
		id: string;
		maintenance: boolean;
		retire: boolean;
		grace?: string;
		force: boolean;
	},
): Promise<void> => {
	if (options.maintenance === options.retire) {
		throw new UsageError("pass exactly one of --maintenance or --retire");
	}

	const node = await requireNode(admin, options.id);
	const main = await admin.registry.mainNode();

	const handover =
		main?.id === node.id
			? await planSwitchover(admin, {
					force: false,
					warnHint: `Fix the WARN lines above, then run it again. To skip them, move the primary first with \`colibri-admin db switchover --force\`.`,
				})
			: null;

	const drain = options.grace
		? `for up to ${options.grace}`
		: "for up to DRAIN_GRACE_MINUTES (120 minutes by default)";

	const action = options.retire ? `retire ${node.id}` : `put ${node.id} into maintenance`;

	await admin.confirm({
		risk: options.force ? "irreversible" : "disruptive",
		title: handover ? `move the main role to ${handover.target}, then ${action}` : action,
		token: node.id,
		effects: [
			...(handover ? switchoverEffects(node.id, handover.target) : []),
			`${node.id} stops taking new sockets and calls and drains ${drain}.`,
			`${clientsOf(node)}, which move to other nodes.`,
			...(options.retire
				? [
						`${node.id} leaves the cluster. \`colibri-admin node remove ${node.id}\` then deletes its stack and data.`,
						`To bring it back, add it again with \`colibri-admin node add\`.`,
					]
				: [
						`${node.id} answers every request with 503 until \`colibri-admin node resume ${node.id}\`.`,
					]),
			...(options.force
				? ["--force skips the quorum floor. Too few nodes may stay up to serve every client."]
				: []),
		],
	});

	if (handover) {
		await runOrder(admin, { kind: "failback", id: randomUUID(), node: handover.target });
		await waitForMain(admin, handover.target);
	}

	await runOrder(admin, {
		kind: "shutdown",
		id: randomUUID(),
		node: options.id,
		mode: options.retire ? "retire" : "maintenance",
		...(options.grace === undefined ? {} : { graceMinutes: parseGrace(options.grace) }),
		...(options.force ? { force: true } : {}),
	});

	if (handover) {
		admin.print(
			`${node.id}'s Postgres keeps rebuilding as a replica of ${handover.target}. Run \`colibri-admin db status\` to follow it.`,
		);
	}
};

export const nodeResume = async (admin: Admin, id: string): Promise<void> => {
	await runOrder(admin, { kind: "resume", id: randomUUID(), node: id });
};

export const nodeRemove = async (
	admin: Admin,
	options: { id: string; force: boolean },
): Promise<void> => {
	const node = await requireNode(admin, options.id);

	await admin.confirm({
		risk: "irreversible",
		title: `remove ${node.id}`,
		token: node.id,
		effects: [
			`Deletes the AppView stack on ${node.id}, its Docker volumes and the Postgres data on that server.`,
			`Deletes its DNS record and forgets the node.`,
			...(options.force && node.state !== "retired"
				? [
						`${node.id} is ${node.state}, and --force removes it without draining. ${clientsOf(node)}, which drop.`,
					]
				: []),
		],
	});

	await runOrder(admin, {
		kind: "deprovision",
		id: randomUUID(),
		node: options.id,
		...(options.force ? { force: true } : {}),
	});
};

export const nodeRecover = async (admin: Admin, id: string): Promise<void> => {
	const node = await requireNode(admin, id);

	await admin.confirm({
		risk: "disruptive",
		title: `restart the stack on ${node.id}`,
		effects: [
			`Restarts every container on ${node.id} and reads its .env again.`,
			`${clientsOf(node)}. Sockets reconnect to other nodes, and calls on it drop for a few seconds.`,
		],
	});

	await runOrder(admin, { kind: "recover", id: randomUUID(), node: id });
};

export const dbHosts = async (admin: Admin): Promise<void> => {
	await admin.confirm({
		risk: "disruptive",
		title: "write every Postgres host into each node's .env",
		effects: [
			"Sets DATABASE_URL on every node to list every node with the main or failover role.",
			"Points each replica at those hosts, which restarts its WAL receiver for a moment.",
			"Nodes read the new DATABASE_URL on their next restart.",
		],
	});

	await runOrder(admin, { kind: "databaseHosts", id: randomUUID() });
};

export const statusDeploy = async (admin: Admin, id: string): Promise<void> => {
	await runOrder(admin, { kind: "deployStatus", id: randomUUID(), node: id });
};

export const monitoringDeploy = async (admin: Admin, id: string): Promise<void> => {
	await runOrder(admin, { kind: "deployMonitoring", id: randomUUID(), node: id });
};

const waitForReplica = async (admin: Admin, node: string): Promise<void> => {
	const deadline = admin.now().getTime() + SWITCHOVER_WAIT_MS;
	let last = "";

	admin.print(`Waiting for ${node}'s Postgres to stream from the new primary.`);

	while (admin.now().getTime() < deadline) {
		const row = (await admin.databaseStatus()).nodes.find((entry) => entry.id === node);
		const state = row ? `${row.postgres}${row.streaming ? ", streaming" : ""}` : "unknown";

		if (state !== last) {
			admin.print(`${node}: ${state}`);
			last = state;
		}

		if (row?.postgres === "replica" && row.streaming) {
			admin.print(`${node} is a streaming replica again. The switchover is complete.`);

			return;
		}

		await admin.sleep(SWITCHOVER_POLL_MS);
	}

	admin.print(
		`${node} isn't streaming yet. Run \`colibri-admin db status\` to keep watching. It rebuilds on its own.`,
	);
};

const planSwitchover = async (
	admin: Admin,
	options: { node?: string | undefined; force: boolean; warnHint?: string },
): Promise<{ target: string; primary: string | null }> => {
	const check = await admin.sendOrder({
		kind: "switchoverCheck",
		id: randomUUID(),
		node: options.node ?? "",
	});

	const [target = "", ...lines] = check.message.split("\n");
	const report = lines.join("\n");

	if (!report) {
		throw new RefusedError(check.message);
	}

	admin.print(report);

	if (/^FAIL /m.test(report)) {
		throw new RefusedError("Fix the FAIL lines above, then run it again.");
	}

	if (/^WARN /m.test(report) && !options.force) {
		throw new RefusedError(
			options.warnHint ??
				"Fix the WARN lines above, then run it again. --force skips them, at the risk the lines describe.",
		);
	}

	const status = await admin.databaseStatus();

	return { target, primary: status.primary };
};

const switchoverEffects = (primary: string, target: string): string[] => {
	return [
		`Writes stop for a few seconds while ${target} catches up and is promoted. Sub nodes queue them for up to WRITE_QUEUE_SECONDS (90 seconds by default).`,
		`${primary}'s Postgres turns read-only and is rebuilt as a replica of ${target}. That copies the whole database and can take a while.`,
		`${target} takes the main role. Rollouts pause during the move.`,
	];
};

const waitForMain = async (admin: Admin, target: string): Promise<void> => {
	const deadline = admin.now().getTime() + MAIN_HANDOVER_WAIT_MS;

	while (admin.now().getTime() < deadline) {
		if ((await admin.registry.mainNode())?.id === target) {
			return;
		}

		await admin.sleep(SWITCHOVER_POLL_MS);
	}

	throw new RefusedError(
		`${target} is the Postgres primary, but it hasn't taken the main role yet. Run the shutdown again once \`colibri-admin node list\` marks ${target} with *`,
	);
};

export const dbSwitchover = async (
	admin: Admin,
	options: { node?: string | undefined; force: boolean; wait: boolean },
): Promise<void> => {
	const status = await planSwitchover(admin, options);
	const { target } = status;
	const primary = status.primary ?? "the current primary";

	await admin.confirm({
		risk: options.force ? "irreversible" : "disruptive",
		title: `move the Postgres primary from ${primary} to ${target}`,
		token: target,
		effects: [
			...switchoverEffects(primary, target),
			`To move back, run \`colibri-admin db switchover ${primary}\`.`,
			...(options.force
				? [
						"--force skips the WARN lines above. Nodes they name can lose writes until they restart.",
					]
				: []),
		],
	});

	await runOrder(admin, {
		kind: "failback",
		id: randomUUID(),
		node: target,
		...(options.force ? { force: true } : {}),
	});

	if (options.wait && status.primary) {
		await waitForReplica(admin, status.primary);
	}
};

const yesNo = (value: boolean): string => {
	return value ? "yes" : "no";
};

export const dbStatus = async (admin: Admin): Promise<void> => {
	const [nodes, main, status] = await Promise.all([
		admin.registry.list(),
		admin.registry.mainNode(),
		admin.databaseStatus(),
	]);

	if (status.nodes.length === 0) {
		admin.print("No node with the main or failover role is registered.");

		return;
	}

	const byId = new Map(nodes.map((node) => [node.id, node]));

	const rows = status.nodes.map((entry) => {
		const node = byId.get(entry.id);

		return [
			entry.id === main?.id ? `${entry.id} *` : entry.id,
			node?.roles.join(",") ?? "-",
			entry.postgres,
			entry.epoch === null ? "-" : String(entry.epoch),
			entry.postgres === "replica" ? yesNo(entry.streaming) : "-",
			entry.lagBytes === null ? "-" : formatBytes(entry.lagBytes),
			node ? yesNo(missingDatabaseHost(nodes, node).length === 0) : "-",
		];
	});

	for (const line of formatTable([
		["NODE", "ROLES", "POSTGRES", "EPOCH", "STREAMING", "LAG", "REACHABLE BY ALL"],
		...rows,
	])) {
		admin.print(line);
	}

	admin.print("");
	admin.print("* holds the main role");
	admin.print("");

	if (!status.primary) {
		admin.print(
			"No Postgres accepts writes. If the primary is gone for good, run `colibri-admin db promote` on the failover node.",
		);

		return;
	}

	const candidates = capableNodes(nodes).filter((node) => node.id !== status.primary);
	const ready: string[] = [];

	for (const node of candidates) {
		const failed = switchoverChecks({
			status,
			nodes,
			target: node.id,
			version: main?.version ?? "",
			now: admin.now().getTime(),
			rolloutRunning: false,
			busy: null,
		}).filter((check) => !check.ok);

		if (failed.length === 0) {
			ready.push(node.id);
		} else {
			admin.print(
				`${node.id} isn't ready: ${failed.map((check) => check.detail ?? check.label).join(". ")}`,
			);
		}
	}

	admin.print(
		ready.length > 0
			? `Ready to switch over to: ${ready.join(", ")}`
			: "No node is ready to take the primary.",
	);
};

export const dbBackup = async (admin: Admin, type: string | undefined): Promise<void> => {
	const chosen = type ?? "full";

	if (!(BACKUP_TYPES as readonly string[]).includes(chosen)) {
		throw new UsageError(`${chosen} is not a backup type, expected ${BACKUP_TYPES.join(", ")}`);
	}

	admin.print(`Running a ${chosen} backup on the main node. This can take a while.`);
	await runOrder(admin, { kind: "backup", id: randomUUID(), type: chosen as BackupType });
};

export const rollout = async (admin: Admin, paused: boolean): Promise<void> => {
	await admin.setRolloutPaused(paused);
	admin.print(paused ? "Rollouts are paused." : "Rollouts are running.");
};

const DEFAULT_ROLLOUT_GRACE_MINUTES = 2;

export const rolloutNow = async (admin: Admin, grace: string | undefined): Promise<void> => {
	const graceMinutes = grace === undefined ? DEFAULT_ROLLOUT_GRACE_MINUTES : parseGrace(grace);

	await admin.confirm({
		risk: "disruptive",
		title: "update every node now",
		effects: [
			"Updates every node to the stable image, one at a time: sub nodes, then the failover node, then the main node.",
			`Each node drains for ${graceMinutes} minutes, and its sockets and calls move to other nodes.`,
			"Without a failover node on the new version, writes wait for up to WRITE_QUEUE_SECONDS while the main node restarts.",
		],
	});

	await runOrder(admin, { kind: "rolloutNow", id: randomUUID(), graceMinutes });
};

export const rolloutRestart = async (admin: Admin, grace: string | undefined): Promise<void> => {
	const graceMinutes = grace === undefined ? DEFAULT_ROLLOUT_GRACE_MINUTES : parseGrace(grace);

	await admin.confirm({
		risk: "disruptive",
		title: "restart every node now",
		effects: [
			"Restarts every node on the stable image, one at a time: sub nodes, then the failover node, then the main node. Each node picks up its .env and the shared config again.",
			`Each node drains for ${graceMinutes} minutes, and its sockets and calls move to other nodes.`,
			"Without a failover node, writes wait for up to WRITE_QUEUE_SECONDS while the main node restarts.",
		],
	});

	await runOrder(admin, { kind: "rolloutNow", id: randomUUID(), graceMinutes, restart: true });
};

export const networkDown = async (admin: Admin, grace: string | undefined): Promise<void> => {
	const nodes = (await admin.registry.list()).filter((node) => node.state !== "retired");
	const sockets = nodes.reduce((total, node) => total + node.connections, 0);
	const calls = nodes.reduce((total, node) => total + node.activeCalls, 0);

	const drain = grace
		? `for up to ${grace}`
		: "for up to DRAIN_GRACE_MINUTES (120 minutes by default)";

	await admin.confirm({
		risk: "disruptive",
		title: "take the whole network down for maintenance",
		effects: [
			`All ${nodes.length} nodes stop taking new sockets and calls and drain ${drain}. ${sockets} sockets and ${calls} calls are open now, and nothing takes them over.`,
			"Every node then answers requests with 503. The main node keeps the main role and stops Jetstream and its background jobs.",
			"Nodes that restart while the network is down stay parked.",
			"colibri-admin network up restarts every node.",
		],
	});

	await runOrder(admin, {
		kind: "networkDown",
		id: randomUUID(),
		...(grace === undefined ? {} : { graceMinutes: parseGrace(grace) }),
	});
};

export const networkUp = async (admin: Admin): Promise<void> => {
	const parked = await admin.registry.networkParkedNodes();

	const others = (await admin.registry.list()).filter(
		(node) => node.state === "maintenance" && !parked.includes(node.id),
	);

	await admin.confirm({
		risk: "disruptive",
		title: "bring the network back",
		effects: [
			`Restarts the ${parked.length} nodes that network down parked: ${parked.join(", ") || "none"}. The main node restarts last.`,
			...(others.length > 0
				? [
						`${others.map((node) => node.id).join(", ")} stay in maintenance, because they were parked before network down.`,
					]
				: []),
			"The main node starts Jetstream from the stored cursor, or from now after a wipe.",
		],
	});

	await runOrder(admin, { kind: "networkUp", id: randomUUID() });
};

const PEER_DID = /^did:web:[a-zA-Z0-9.%:-]+$/;

const peerDid = (value: string): string => {
	if (!PEER_DID.test(value)) {
		throw new UsageError(`${value} isn't an AppView DID, which starts with did:web:`);
	}

	return value;
};

export const federationBlock = async (admin: Admin, did: string, note?: string): Promise<void> => {
	await admin.peers.block(peerDid(did), note);
	admin.print(`Blocked ${did}. Nodes refuse its requests within 30 seconds.`);
};

export const federationUnblock = async (admin: Admin, did: string): Promise<void> => {
	const removed = await admin.peers.unblock(peerDid(did));

	admin.print(removed ? `Unblocked ${did}.` : `${did} wasn't blocked.`);
};

export const federationList = async (admin: Admin): Promise<void> => {
	const peers = await admin.peers.list();

	if (peers.length === 0) {
		admin.print("No AppViews are blocked.");

		return;
	}

	for (const line of formatTable([
		["APPVIEW", "BLOCKED SINCE", "NOTE"],
		...peers.map((peer) => [peer.did, peer.updatedAt, peer.note ?? ""]),
	])) {
		admin.print(line);
	}
};

export const configList = async (admin: Admin): Promise<void> => {
	const keys = await admin.config.keys();

	if (keys.length === 0) {
		admin.print("No shared settings are stored.");

		return;
	}

	for (const key of keys) {
		admin.print(key);
	}
};

export const configSet = async (admin: Admin, key: string, value: string): Promise<void> => {
	if (!isSharedKey(key)) {
		throw new RefusedError(`${key} is not a setting every node shares`);
	}

	await admin.config.set(key, value);
	admin.print(`Stored ${key}. Nodes pick it up when they next start.`);
};

export const configUnset = async (admin: Admin, key: string): Promise<void> => {
	if ((await admin.config.keys()).includes(key)) {
		await admin.confirm({
			risk: "disruptive",
			title: `remove the shared setting ${key}`,
			effects: [
				`Removes ${key} from the settings every node shares. The stored value is gone afterwards.`,
				`Nodes that start after this use their own .env value for ${key}, or the default.`,
			],
		});
	}

	const removed = await admin.config.unset(key);

	admin.print(removed ? `Removed ${key}.` : `${key} was not stored.`);
};

export const configImport = async (
	admin: Admin,
	options: { file: string; dryRun: boolean },
): Promise<void> => {
	const entries = Object.entries(parseEnv(await admin.readFile(options.file))).filter(
		(entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "",
	);

	const shared = entries.filter(([key]) => isSharedKey(key));
	const skipped = entries.filter(([key]) => !isSharedKey(key)).map(([key]) => key);
	const stored = await admin.config.values();

	const replaced = shared
		.filter(([key, value]) => stored[key] !== undefined && stored[key] !== value)
		.map(([key]) => key);

	if (!options.dryRun && replaced.length > 0) {
		await admin.confirm({
			risk: "disruptive",
			title: `replace ${replaced.length} shared settings`,
			effects: [
				`Replaces the stored values of ${replaced.join(", ")}. The old values are gone afterwards.`,
				"Nodes pick up the new values when they next start.",
			],
		});
	}

	if (!options.dryRun) {
		for (const [key, value] of shared) {
			await admin.config.set(key, value);
		}
	}

	admin.print(
		`${options.dryRun ? "Would store" : "Stored"} ${shared.length} shared settings: ${shared.map(([key]) => key).join(", ") || "none"}`,
	);

	if (skipped.length > 0) {
		admin.print(`Kept local to each node: ${skipped.join(", ")}`);
	}
};

export const hostsParked = async (admin: Admin): Promise<void> => {
	const hosts = await admin.parkedHosts.list();

	if (hosts.length === 0) {
		admin.print("No PDS hosts are parked.");

		return;
	}

	const now = admin.now();

	const rows = hosts.map((host) => [
		host.host,
		host.reason,
		age(host.parkedAt, now),
		host.lastError ?? "-",
	]);

	for (const line of formatTable([["HOST", "REASON", "PARKED", "LAST ERROR"], ...rows])) {
		admin.print(line);
	}
};

export const hostsUnpark = async (admin: Admin, host: string): Promise<void> => {
	const removed = await admin.parkedHosts.unpark(host);

	admin.print(
		removed
			? `Unparked ${host}. The main node syncs its repos again from its next sweep.`
			: `${host} was not parked.`,
	);
};
