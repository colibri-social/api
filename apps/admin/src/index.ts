#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import * as clack from "@clack/prompts";
import {
	CLUSTER_STATE_ID,
	connectKuma,
	createConfigStore,
	createRegistry,
	probeNode,
	promoteLocal,
	readDatabaseStatus,
	readPolyfillBucket,
	slotName,
} from "@colibri-social/appview/cluster";
import {
	createPeerStore,
	hostUrls,
	openDatabase,
	pickPrimary,
	probeHost,
} from "@colibri-social/appview-db";
import { S3BlobBucket } from "@colibri-social/blobs";
import { SecretBox } from "@colibri-social/community";
import {
	type Admin,
	configImport,
	configList,
	configSet,
	configUnset,
	dbBackup,
	dbHosts,
	dbStatus,
	dbSwitchover,
	federationBlock,
	federationList,
	federationUnblock,
	hostsParked,
	hostsUnpark,
	monitoringDeploy,
	networkDown,
	networkUp,
	nodeAdd,
	nodeList,
	nodeLocation,
	nodeRecover,
	nodeRemove,
	nodeResume,
	nodeShutdown,
	RefusedError,
	rollout,
	rolloutNow,
	rolloutRestart,
	statusDeploy,
	UsageError,
} from "./commands.js";
import { type ConfirmPrompts, type ConfirmRequest, createConfirm } from "./confirm.js";
import { CopyRefusedError, copyDatabase } from "./db-copy.js";
import { POLYFILL_PREFIX, WipeRefusedError, wipeDatabase } from "./db-wipe.js";
import { openOrderBus, sendOrder } from "./orders.js";
import { createParkedHosts } from "./parked-hosts.js";
import {
	createIncident,
	endMaintenance,
	listIncidents,
	listMaintenance,
	resolveIncident,
	type StatusDeps,
	StatusUsageError,
	scheduleMaintenance,
	updateIncident,
} from "./status/commands.js";
import { type Prompts, runStatusTui } from "./status/tui.js";

const USAGE = `colibri-admin, run it inside the AppView container of the main node

Nodes
  node list
  node add <id> --region <region> --roles <roles> [--location <text>]
                   [--public-url <url>] [--ip <public ip> [--workers <n>]]
  node location <id> [<text>]
  node shutdown <id> --maintenance|--retire [--grace 15m]      [disruptive]
  node shutdown <id> ... --force                               [irreversible]
  node resume <id>
  node recover <id>                                            [disruptive]
  node remove <id> [--force]                                   [irreversible]

Database
  db status
  db switchover <node> [--no-wait]                             [disruptive]
  db hosts                                                     [disruptive]
  db failback [--no-wait]                                      [disruptive]
  db switchover|failback ... --force                           [irreversible]
  db promote                                                   [irreversible]
  db backup [full|diff|incr]
  db copy --from <libSQL url> --to <Postgres url> [--truncate] [irreversible with --truncate]
  db wipe [--force]                                            [irreversible]

Network
  network down [--grace 15m]                                   [disruptive]
  network up                                                   [disruptive]

Rollouts
  rollout pause|resume
  rollout now [--grace 2m]                                     [disruptive]
  rollout restart [--grace 2m]                                 [disruptive]

Status page and monitoring
  status
  status deploy <node>
  status incident list [--all]
  status incident create <title> [--message <text>] [--style warning]
  status incident update <id> <message> [--title <text>] [--style <style>]
  status incident resolve <id> [<message>]
  status maintenance list
  status maintenance schedule <title> --start now|+30m|<ISO> --end +2h|<ISO> [--nodes a,b] [--message <text>]
  status maintenance end <id>
  monitoring deploy <node>

Federation
  federation list
  federation block <did:web:...> [--note <text>]
  federation unblock <did:web:...>

PDS hosts
  hosts parked
  hosts unpark <host>

Shared settings
  config list
  config set <KEY> <value>
  config unset <KEY>                                           [disruptive]
  config import <file|-> [--dry-run]                           [disruptive when it replaces values]

Disruptive commands describe what they do and ask before they run. Pass --yes to skip the
question. Irreversible commands ask you to type the node ID, "truncate" for db copy, or "wipe" for db wipe. Pass
--confirm <node id> to skip that question. Without a terminal, both refuse unless you pass the flag.`;

const fail = (message: string, code: number): never => {
	process.stderr.write(`${message}\n`);
	process.exit(code);
};

const required = (value: string | undefined, name: string): string => {
	if (!value) {
		throw new UsageError(`missing ${name}`);
	}

	return value;
};

type Confirm = (request: ConfirmRequest) => Promise<void>;

const promoteHere = async (confirm: Confirm): Promise<number> => {
	const localUrl = process.env.LOCAL_POSTGRES_URL || process.env.DATABASE_READ_URL;
	const databaseUrl = process.env.DATABASE_URL;
	const nodeId = process.env.NODE_ID;

	if (!localUrl || !databaseUrl || !nodeId) {
		process.stderr.write(
			"db promote runs on a failover node with LOCAL_POSTGRES_URL or DATABASE_READ_URL, DATABASE_URL and NODE_ID\n",
		);

		return 2;
	}

	const primary = pickPrimary(
		await Promise.all(hostUrls(databaseUrl).map((url) => probeHost(url))),
	);

	if (primary) {
		process.stderr.write(
			"A primary still accepts writes. Fail over only when it's gone, or use db failback\n",
		);

		return 1;
	}

	const replica = await probeNode(localUrl);

	try {
		await confirm({
			risk: "irreversible",
			title: `promote ${nodeId}'s Postgres to the primary`,
			token: nodeId,
			effects: [
				`${nodeId}'s Postgres becomes the primary with a new epoch, and ${nodeId} takes the main role.`,
				replica?.replayedAt
					? `Writes made after ${replica.replayedAt} that didn't reach this replica are lost.`
					: "This replica reports no replayed writes. Anything the old primary had and this replica didn't is lost.",
				"If the old primary comes back, it's fenced and rebuilt as a replica, and its writes that never reached this node are dropped.",
				"Use this only when the primary is gone for good. While it runs, use `colibri-admin db switchover` instead.",
			],
		});
	} catch (error) {
		if (error instanceof RefusedError) {
			process.stderr.write(`${error.message}\n`);

			return 1;
		}

		throw error;
	}

	const local = openDatabase({ url: localUrl, maxConnections: 1 });

	const slots = await local.primary
		.select({ id: local.tables.nodes.id, state: local.tables.nodes.state })
		.from(local.tables.nodes)
		.then((rows) =>
			rows
				.filter((row) => row.id !== nodeId && row.state !== "retired")
				.map((row) => slotName(row.id)),
		)
		.catch(() => [] as string[])
		.finally(() => local.close());

	try {
		const epoch = await promoteLocal({
			localUrl,
			nodeId,
			slots,
			log: { info: () => {}, warn: () => {} },
		});

		process.stdout.write(`Promoted this node's Postgres. The cluster is on epoch ${epoch}.\n`);

		return 0;
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);

		return 1;
	}
};

const runDbCommand = async (
	command: string | undefined,
	values: { from?: string | undefined; to?: string | undefined; truncate?: boolean },
	confirm: Confirm,
): Promise<number> => {
	if (command === "promote") {
		return promoteHere(confirm);
	}

	if (command !== "copy" || !values.from || !values.to) {
		process.stderr.write(`db copy needs --from and --to\n\n${USAGE}\n`);

		return 2;
	}

	const source = openDatabase({ url: values.from, maxConnections: 2 });
	const target = openDatabase({ url: values.to, maxConnections: 4 });
	const started = Date.now();

	try {
		const copied = await copyDatabase({
			source,
			target,
			truncate: values.truncate ?? false,
			beforeTruncate: (tables) =>
				confirm({
					risk: "irreversible",
					title: "empty the target database",
					token: "truncate",
					effects: [
						`Empties every table in the target Postgres database before copying. ${tables.length} tables have rows now: ${tables.join(", ")}.`,
						"Those rows are gone afterwards. Take a backup of the target first if you need them.",
					],
				}),
			print: (line) => process.stdout.write(`${line}\n`),
		});

		const rows = copied.reduce((total, table) => total + table.rows, 0);

		process.stdout.write(
			`Copied ${rows} rows in ${copied.length} tables in ${Math.round((Date.now() - started) / 1000)} s. Row counts match.\n`,
		);

		return 0;
	} catch (error) {
		if (error instanceof CopyRefusedError || error instanceof RefusedError) {
			process.stderr.write(`${error.message}\n`);

			return 1;
		}

		throw error;
	} finally {
		await source.close();
		await target.close();
	}
};

const main = async (): Promise<void> => {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			region: { type: "string" },
			roles: { type: "string" },
			location: { type: "string" },
			"public-url": { type: "string" },
			ip: { type: "string" },
			workers: { type: "string" },
			maintenance: { type: "boolean", default: false },
			retire: { type: "boolean", default: false },
			grace: { type: "string" },
			force: { type: "boolean", default: false },
			"dry-run": { type: "boolean", default: false },
			from: { type: "string" },
			to: { type: "string" },
			truncate: { type: "boolean", default: false },
			message: { type: "string" },
			style: { type: "string" },
			title: { type: "string" },
			start: { type: "string" },
			end: { type: "string" },
			nodes: { type: "string" },
			all: { type: "boolean", default: false },
			yes: { type: "boolean", default: false },
			confirm: { type: "string" },
			"no-wait": { type: "boolean", default: false },
			note: { type: "string" },
			help: { type: "boolean", default: false },
		},
	});

	const [group, command, first, second] = positionals;

	if (values.help || !group) {
		process.stdout.write(`${USAGE}\n`);
		process.exit(values.help ? 0 : 2);
	}

	const confirm = createConfirm(
		clack as unknown as ConfirmPrompts,
		{ yes: values.yes, confirm: values.confirm },
		Boolean(process.stdin.isTTY && process.stdout.isTTY),
	);

	if (
		group === "db" &&
		!["failback", "switchover", "backup", "status", "wipe"].includes(command ?? "")
	) {
		process.exit(await runDbCommand(command, values, confirm));
	}

	const url = process.env.DATABASE_URL ?? fail("DATABASE_URL is not set", 2);
	const database = openDatabase({ url, maxConnections: 2 });
	const bus = await openOrderBus(url, database);
	const { primary, tables } = database;

	const configStore = async (): Promise<Admin["config"]> => {
		const key =
			process.env.CREDENTIAL_ENCRYPTION_KEY ?? fail("CREDENTIAL_ENCRYPTION_KEY is not set", 2);

		return createConfigStore(database, await SecretBox.fromBase64(key));
	};

	const admin: Admin = {
		registry: createRegistry(database),
		peers: createPeerStore(database),
		parkedHosts: createParkedHosts(database),
		config: {
			set: async (key, value) => (await configStore()).set(key, value),
			unset: async (key) => (await configStore()).unset(key),
			keys: async () => (await configStore()).keys(),
			values: async () => (await configStore()).values(),
		},
		sendOrder: async (order) => {
			if (!bus) {
				throw new RefusedError("orders need the Postgres setup with a running main node");
			}

			return sendOrder(bus, order);
		},
		setRolloutPaused: async (paused) => {
			const updatedAt = new Date().toISOString();

			await primary
				.insert(tables.clusterState)
				.values({ id: CLUSTER_STATE_ID, rolloutPaused: paused, updatedAt })
				.onConflictDoUpdate({
					target: tables.clusterState.id,
					set: { rolloutPaused: paused, updatedAt },
				});
		},
		confirm,
		databaseStatus: async () =>
			readDatabaseStatus({ databaseUrl: url, nodes: await createRegistry(database).list() }),
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		readFile: async (path) => {
			if (path !== "-") {
				return readFile(path, "utf8");
			}

			const chunks: Buffer[] = [];

			for await (const chunk of process.stdin) chunks.push(chunk as Buffer);

			return Buffer.concat(chunks).toString("utf8");
		},
		now: () => new Date(),
		print: (line) => process.stdout.write(`${line}\n`),
	};

	const statusDeps = async (): Promise<StatusDeps & { close: () => void }> => {
		const shared = await admin.config.values();

		const setting = (key: string) => {
			return process.env[key] || shared[key];
		};

		const url = setting("KUMA_URL");
		const username = setting("KUMA_USERNAME");
		const password = setting("KUMA_PASSWORD");

		if (!url || !username || !password) {
			throw new RefusedError("set KUMA_URL, KUMA_USERNAME and KUMA_PASSWORD first");
		}

		const kuma = connectKuma({
			url,
			username,
			password,
			log: { info: () => {}, warn: () => {} },
		});

		return {
			kuma,
			slug: setting("KUMA_STATUS_SLUG") ?? "colibri",
			nodes: () => admin.registry.list(),
			print: admin.print,
			now: admin.now,
			close: () => kuma.close(),
		};
	};

	const polyfillBucket = async (): Promise<S3BlobBucket | null> => {
		const shared = process.env.CREDENTIAL_ENCRYPTION_KEY ? await admin.config.values() : {};

		const local = Object.fromEntries(
			Object.entries(process.env).filter(([key, value]) => key.startsWith("POLYFILL_S3_") && value),
		);

		try {
			const config = readPolyfillBucket({ ...shared, ...local });

			return config ? new S3BlobBucket(config) : null;
		} catch (error) {
			throw new RefusedError(error instanceof Error ? error.message : String(error));
		}
	};

	const runWipe = async (): Promise<void> => {
		const bucket = await polyfillBucket();

		try {
			await wipeDatabase({
				database,
				registry: admin.registry,
				bucket,
				force: values.force,
				now: admin.now,
				print: admin.print,
				beforeWipe: (plan) =>
					confirm({
						risk: "irreversible",
						title: "wipe the AppView data",
						token: "wipe",
						effects: [
							`Empties every table except the cluster setup. ${plan.tables.length} tables have rows now: ${plan.tables.map((entry) => `${entry.table} ${entry.rows}`).join(", ") || "none"}.`,
							"Keeps cluster_config, cluster_state, nodes, node_join_tokens, telemetry_state, the migrations and the monitoring fingerprint. Jetstream starts from now on the next start.",
							plan.objects === null
								? "No polyfill bucket is configured, so no objects are deleted."
								: `Deletes ${plan.objects} objects under ${POLYFILL_PREFIX} in the polyfill bucket.`,
							"Nothing comes back afterwards. Run colibri-admin db backup full first if you need the data.",
						],
					}),
			});
		} catch (error) {
			if (error instanceof WipeRefusedError) throw new RefusedError(error.message);

			throw error;
		}

		admin.print(
			"Blob caches keep their files. Empty BLOB_DISK_CACHE_DIR on every node to free that space.",
		);
	};

	const runStatus = async (): Promise<void> => {
		const deps = await statusDeps();
		const [, area, action, ...rest] = positionals;

		const id = (value: string | undefined) => {
			const parsed = Number(required(value, "<id>"));

			if (!Number.isInteger(parsed)) throw new UsageError(`${value} isn't an ID`);

			return parsed;
		};

		const text = (parts: string[], name: string) => {
			return required(parts.join(" ") || undefined, name);
		};

		try {
			switch (`${area ?? ""} ${action ?? ""}`.trim()) {
				case "":
					return await runStatusTui(
						{ ...deps, print: (line) => clack.log.info(line) },
						clack as unknown as Prompts,
					);
				case "incident list":
					return await listIncidents(deps, values.all);
				case "incident create":
					await createIncident(deps, {
						title: text(rest, "<title>"),
						...(values.message ? { message: values.message } : {}),
						...(values.style ? { style: values.style } : {}),
					});

					return;
				case "incident update":
					await updateIncident(deps, {
						id: id(rest[0]),
						message: text(rest.slice(1), "<message>"),
						...(values.title ? { title: values.title } : {}),
						...(values.style ? { style: values.style } : {}),
					});

					return;
				case "incident resolve":
					return await resolveIncident(deps, {
						id: id(rest[0]),
						...(rest.length > 1 ? { message: rest.slice(1).join(" ") } : {}),
					});
				case "maintenance list":
					return await listMaintenance(deps);
				case "maintenance schedule":
					await scheduleMaintenance(deps, {
						title: text(rest, "<title>"),
						start: required(values.start, "--start"),
						end: required(values.end, "--end"),
						...(values.nodes ? { nodes: values.nodes } : {}),
						...(values.message ? { message: values.message } : {}),
					});

					return;
				case "maintenance end":
					return await endMaintenance(deps, id(rest[0]));
				default:
					throw new UsageError(`unknown command: ${positionals.join(" ")}`);
			}
		} catch (error) {
			if (error instanceof StatusUsageError) throw new UsageError(error.message);

			throw error;
		} finally {
			deps.close();
		}
	};

	const run = async (): Promise<void> => {
		if (group === "status" && command !== "deploy") {
			return runStatus();
		}

		switch (`${group} ${command ?? ""}`.trim()) {
			case "node list":
				return nodeList(admin);
			case "node add":
				return nodeAdd(admin, {
					id: required(first, "<id>"),
					region: required(values.region, "--region"),
					roles: required(values.roles, "--roles"),
					...(values.location ? { location: values.location } : {}),
					...(values["public-url"] ? { publicUrl: values["public-url"] } : {}),
					...(values.ip ? { ip: values.ip } : {}),
					...(values.workers ? { workers: values.workers } : {}),
				});
			case "node shutdown":
				return nodeShutdown(admin, {
					id: required(first, "<id>"),
					maintenance: values.maintenance,
					retire: values.retire,
					...(values.grace ? { grace: values.grace } : {}),
					force: values.force,
				});
			case "node location":
				return nodeLocation(admin, required(first, "<id>"), second);
			case "node resume":
				return nodeResume(admin, required(first, "<id>"));
			case "monitoring deploy":
				return monitoringDeploy(admin, required(first, "<node>"));
			case "status deploy":
				return statusDeploy(admin, required(first, "<node>"));
			case "db hosts":
				return dbHosts(admin);
			case "node recover":
				return nodeRecover(admin, required(first, "<id>"));
			case "node remove":
				return nodeRemove(admin, { id: required(first, "<id>"), force: values.force });
			case "db backup":
				return dbBackup(admin, first);
			case "db status":
				return dbStatus(admin);
			case "db wipe":
				return runWipe();
			case "network down":
				return networkDown(admin, values.grace);
			case "network up":
				return networkUp(admin);
			case "db failback":
				return dbSwitchover(admin, { force: values.force, wait: !values["no-wait"] });
			case "db switchover":
				return dbSwitchover(admin, {
					node: required(first, "<node>"),
					force: values.force,
					wait: !values["no-wait"],
				});
			case "rollout pause":
				return rollout(admin, true);
			case "rollout resume":
				return rollout(admin, false);
			case "rollout now":
				return rolloutNow(admin, values.grace);
			case "rollout restart":
				return rolloutRestart(admin, values.grace);
			case "federation list":
				return federationList(admin);
			case "federation block":
				return federationBlock(admin, required(first, "<did>"), values.note);
			case "federation unblock":
				return federationUnblock(admin, required(first, "<did>"));
			case "hosts parked":
				return hostsParked(admin);
			case "hosts unpark":
				return hostsUnpark(admin, required(first, "<host>"));
			case "config list":
				return configList(admin);
			case "config set":
				return configSet(admin, required(first, "<KEY>"), required(second, "<value>"));
			case "config unset":
				return configUnset(admin, required(first, "<KEY>"));
			case "config import":
				return configImport(admin, { file: required(first, "<file>"), dryRun: values["dry-run"] });
			default:
				throw new UsageError(`unknown command: ${positionals.join(" ")}`);
		}
	};

	let code = 0;

	try {
		await run();
	} catch (error) {
		if (error instanceof UsageError) {
			process.stderr.write(`${error.message}\n\n${USAGE}\n`);
			code = 2;
		} else if (error instanceof RefusedError) {
			process.stderr.write(`${error.message}\n`);
			code = 1;
		} else {
			throw error;
		}
	} finally {
		await bus?.close();
		await database.close();
	}

	process.exit(code);
};

await main();
