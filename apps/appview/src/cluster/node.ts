import { randomUUID } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { hostname } from "node:os";
import { resolve } from "node:path";
import {
	appliedMigrations,
	type NodeRole,
	type NodeState,
	parsePostgresUrl,
	type WriteMode,
} from "@colibri-social/appview-db";
import { social } from "@colibri-social/lexicons";
import { eq } from "drizzle-orm";
import pg from "pg";
import { REPLAY_WAIT_MS } from "../bus.js";
import type { AppContext } from "../context.js";
import { POLYFILL_BLOB_MAX_BYTES } from "../polyfill/blobs.js";
import { resolveVersion } from "../routes/server.js";
import { createAnsibleRunner } from "./ansible.js";
import { type Cloudflare, createCloudflare, parseGeoRegions } from "./cloudflare.js";
import { ControlClient } from "./control-client.js";
import { ControlServer } from "./control-server.js";
import { blocking, formatChecks } from "./db-status.js";
import { checkSwitchover, type FailbackDeps, runFailback } from "./failback.js";
import { askAlive, createFailoverWatch, FAILOVER_CHECK_MS, watchPrimary } from "./failover.js";
import { createFencing, createPrimaryCheck, FENCE_CHECK_MS, nodeDatabaseUrl } from "./fencing.js";
import { createHandover, type DeferState, shouldDefer } from "./handover.js";
import { resolveImage } from "./image-source.js";
import { connectKuma, createKumaSync } from "./kuma.js";
import {
	createMonitoringSync,
	MONITORING_FINGERPRINT_KEY,
	monitoringFingerprint,
} from "./monitoring-sync.js";
import { joinCluster, ownCredentials } from "./node-secret.js";
import {
	type ClusterOrder,
	clusterBusy,
	handleOrder,
	type OrderDeps,
	startAlloyOnJoin,
} from "./orders.js";
import { ALIVE_PATH, type Alive, aliveSchema, type DrainMode, type NodeFrame } from "./protocol.js";
import {
	type BackupKeys,
	databaseHostRuns,
	databaseParts,
	missingForProvisioning,
	needsPostgres,
	provisionVars,
} from "./provisioning.js";
import type { NodeAddress, NodeIdentity, NodeRow } from "./registry.js";
import { createRollout, type Rollout } from "./rollout.js";
import { WriteProxy } from "./write-proxy.js";

const FORWARDED_BODY_LIMITS: Readonly<Record<string, number>> = {
	[social.colibri.beta.polyfill.uploadBlob.$nsid]: POLYFILL_BLOB_MAX_BYTES,
};

const HEARTBEAT_MS = 15_000;

const DEFAULT_REGION = "default";

const POOL_SYNC_MS = 60_000;

const HANDOVER_CHECK_MS = 30_000;

const INVITE_MS = 60_000;

const ALIVE_TIMEOUT_MS = 2_000;

const SELF_RESTART_DELAY_MS = 2_000;

export type ClusterNodeDeps = {
	ctx: AppContext;
	roles: ReadonlySet<NodeRole>;
	isMain: () => boolean;
	load: () => { connections: number; activeCalls: number };
	onDrain: (mode: DrainMode, graceMinutes: number | undefined) => void;
	onResume: () => void;
	onNetworkPark: (graceMinutes: number | undefined) => void;
	onWriteMode: (mode: WriteMode) => void;
	yieldMain: (target: string) => Promise<boolean>;
	app: (request: IncomingMessage, response: ServerResponse) => void;
};

export type ClusterNode = {
	readonly parked: boolean;
	report: (frame: NodeFrame) => void;
	setState: (state: NodeState, drainDeadline?: Date | null) => Promise<void>;
	order: (order: ClusterOrder) => Promise<void>;
	becameMain: () => Promise<void>;
	releasedMain: () => void;
	checkForUpdate: () => void;
	mayTakeMain: () => Promise<boolean>;
	inviteToMain: (target: string) => void;
	stop: () => Promise<void>;
};

const nodeAddress = (ctx: AppContext): NodeAddress => {
	const { config } = ctx;

	return {
		publicUrl: config.NODE_PUBLIC_URL ?? config.PUBLIC_URL,
		tailnetUrl: config.NODE_TAILNET_URL ?? `http://${hostname()}:${config.CLUSTER_PORT}`,
		...(config.SFU_ANNOUNCED_IP ? { announcedIp: config.SFU_ANNOUNCED_IP } : {}),
		version: resolveVersion(),
	};
};

const startCloudflare = (ctx: AppContext): Cloudflare | null => {
	const { config, log } = ctx;

	if (!config.CLOUDFLARE_API_TOKEN || !config.CLOUDFLARE_ZONE_ID) {
		return null;
	}

	try {
		return createCloudflare({
			token: config.CLOUDFLARE_API_TOKEN,
			accountId: config.CLOUDFLARE_ACCOUNT_ID,
			zoneId: config.CLOUDFLARE_ZONE_ID,
			loadBalancerId: config.CLOUDFLARE_LB_ID,
			geo: parseGeoRegions(config.CLOUDFLARE_GEO_REGIONS),
			mainRegion: config.NODE_REGION ?? DEFAULT_REGION,
			log,
		});
	} catch (error) {
		log.error({ err: error }, "cloudflare.misconfigured");

		return null;
	}
};

const isPrimaryAt = async (url: string): Promise<boolean> => {
	const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 3_000 });

	client.on("error", () => {});

	try {
		await client.connect();

		const result = await client.query<{ recovery: boolean }>(
			"select pg_is_in_recovery() as recovery",
		);

		return result.rows[0]?.recovery === false;
	} finally {
		await client.end().catch(() => {});
	}
};

const readBackupKeys = async (file: string): Promise<BackupKeys | null> => {
	const [key, publicKey] = await Promise.all([
		readFile(file, "utf8").catch(() => null),
		readFile(`${file}.pub`, "utf8").catch(() => null),
	]);

	return key && publicKey ? { key, publicKey } : null;
};

export const startClusterNode = async (deps: ClusterNodeDeps): Promise<ClusterNode | null> => {
	const { ctx, roles } = deps;
	const { config, registry, log } = ctx;

	if (!ctx.clustered) {
		return null;
	}

	const identity: NodeIdentity = {
		id: ctx.nodeId,
		region: config.NODE_REGION ?? DEFAULT_REGION,
		roles: [...roles],
	};

	const address = nodeAddress(ctx);

	const mainCapable = roles.has("main") || roles.has("failover");

	const joined = roles.has("main")
		? null
		: await joinCluster({
				file: config.NODE_SECRET_FILE,
				mainUrl: config.MAIN_NODE_URL,
				token: config.CLUSTER_JOIN_TOKEN,
				address,
			});

	const state = await registry.register(identity, address);

	const credentials = roles.has("main")
		? await ownCredentials({
				file: config.NODE_SECRET_FILE,
				id: identity.id,
				verify: registry.verify,
				issue: registry.issueSecret,
			})
		: joined;

	const parked = state === "maintenance" || state === "retired";

	log.info({ node: identity.id, region: identity.region, state }, "cluster.registered");

	const drainWaiters = new Map<string, Set<() => void>>();

	const drained = (nodeId: string, timeoutMs: number): Promise<boolean> => {
		return new Promise((settle) => {
			const waiters = drainWaiters.get(nodeId) ?? new Set<() => void>();

			const finish = (outcome: boolean) => {
				clearTimeout(timer);
				waiters.delete(done);
				settle(outcome);
			};

			const done = () => {
				return finish(true);
			};

			const timer = setTimeout(() => finish(false), timeoutMs);

			waiters.add(done);
			drainWaiters.set(nodeId, waiters);
		});
	};

	const primaryWatch =
		ctx.database.dialect === "postgres"
			? watchPrimary({ ping: () => ctx.database.ping(), log })
			: null;

	let onJoined: ((nodeId: string) => void) | null = null;

	const control = ctx.clustered
		? new ControlServer({
				registry,
				log,
				nodeId: ctx.nodeId,
				isMain: deps.isMain,
				draining: () => ctx.drain.draining,
				primaryDownSince: () => primaryWatch?.downSince ?? null,
				config: () => ctx.clusterConfig.values(),
				app: deps.app,
				blobs: ctx.polyfillBlobs.ownBucket,
				onJoined: (nodeId) => onJoined?.(nodeId),
				onFrame: (nodeId, frame) => {
					log.info({ node: nodeId, mode: frame.mode }, "cluster.drained");

					if (frame.mode === "update") {
						for (const done of [...(drainWaiters.get(nodeId) ?? [])]) done();
					}
				},
			})
		: null;

	if (control) {
		const port = await control.listen(config.CLUSTER_PORT, config.HOST);

		log.info({ port }, "cluster.listening");
	}

	const secret = credentials?.secret ?? null;

	const mainUrl = async (): Promise<string | null> => {
		const main = await registry.mainNode().catch(() => null);

		if (main) {
			return main.id === ctx.nodeId ? null : main.tailnetUrl;
		}

		return config.MAIN_NODE_URL ?? null;
	};

	if (secret && roles.has("api")) {
		ctx.writeProxy = new WriteProxy({
			nodeId: ctx.nodeId,
			secret,
			windowMs: config.WRITE_QUEUE_SECONDS * 1_000,
			mainUrl,
			ownUrl: `http://127.0.0.1:${config.CLUSTER_PORT}`,
			log,
			onMode: deps.onWriteMode,
			forwarding: () => !deps.isMain(),
			bodyLimits: FORWARDED_BODY_LIMITS,
			awaitReplica: async () => {
				const lsn = await ctx.database.writeLsn();

				if (!lsn) return;

				const caughtUp = await ctx.database.waitForReplay(lsn, REPLAY_WAIT_MS);

				if (!caughtUp) log.warn({ lsn }, "writes.replicaBehind");
			},
		});
	}

	let invitedUntil = 0;

	let localBehind = async (): Promise<boolean> => {
		return false;
	};

	let reportedBehind = false;
	const deferState: DeferState = { unclaimedSince: null };

	const mainNodesAlive = async (): Promise<(Alive | null)[]> => {
		const preferred = (await registry.list()).filter(
			(node) =>
				node.id !== ctx.nodeId &&
				node.roles.includes("main") &&
				node.state !== "retired" &&
				node.state !== "maintenance",
		);

		return Promise.all(
			preferred.map((node) =>
				fetch(new URL(ALIVE_PATH, node.tailnetUrl), {
					signal: AbortSignal.timeout(ALIVE_TIMEOUT_MS),
				})
					.then(async (response) => {
						const parsed = response.ok ? aliveSchema.safeParse(await response.json()) : null;

						return parsed?.success ? parsed.data : null;
					})
					.catch(() => null),
			),
		);
	};

	const mayTakeMain = async (): Promise<boolean> => {
		const behind = await localBehind().catch(() => false);

		if (behind !== reportedBehind) {
			reportedBehind = behind;

			if (behind) log.warn("main.localDatabaseBehind");
		}

		if (behind) return false;

		if (roles.has("main") || Date.now() < invitedUntil) {
			return true;
		}

		const answers = await mainNodesAlive().catch(() => []);

		return !shouldDefer(answers, deferState, Date.now());
	};

	const link = secret
		? new ControlClient({
				nodeId: ctx.nodeId,
				secret,
				log,
				mainUrl,
				onFrame: (frame) => {
					if (frame.t === "drain") deps.onDrain(frame.mode, frame.graceMinutes);
					if (frame.t === "resume") deps.onResume();
					if (frame.t === "takeMain") invitedUntil = Date.now() + INVITE_MS;
				},
			})
		: null;

	if (!secret && !roles.has("main")) {
		log.warn({ node: ctx.nodeId }, "cluster.unlinked.noSecret");
	}

	link?.start();

	const ansible =
		mainCapable &&
		(await access(config.SSH_KEY_FILE).then(
			() => true,
			() => false,
		))
			? createAnsibleRunner({
					directory: config.ANSIBLE_DIR,
					user: config.SSH_USER,
					keyFile: config.SSH_KEY_FILE,
					log,
				})
			: undefined;

	const cloudflare = mainCapable ? startCloudflare(ctx) : null;

	const send = (nodeId: string, frame: Parameters<ControlServer["send"]>[1]) => {
		return control?.send(nodeId, frame) ?? false;
	};

	const rollout: Rollout | null =
		ansible && config.UPDATE_POLL_MINUTES > 0
			? createRollout({
					registry,
					self: ctx.nodeId,
					image: config.NODE_IMAGE,
					stackDir: config.STACK_DIR,
					drainMinutes: config.DRAIN_GRACE_MINUTES,
					resolve: (image) =>
						resolveImage(image, {
							credentials: config.REGISTRY_TOKEN
								? { user: config.REGISTRY_USER ?? "colibri", token: config.REGISTRY_TOKEN }
								: undefined,
						}),
					appliedMigrations: () => appliedMigrations(ctx.database),
					ansible,
					send,
					...(control
						? {
								linkState: (nodeId: string) => ({
									...control.linkHistory(nodeId),
									linked: control.linked,
								}),
							}
						: {}),
					drained,
					active: () => deps.isMain() && !ctx.drain.draining,
					yieldMain: deps.yieldMain,
					...(ctx.database.dialect === "postgres"
						? {
								holdsPrimary: (node: NodeRow) => {
									return isPrimaryAt(nodeDatabaseUrl(config.DATABASE_URL, node));
								},
							}
						: {}),
					log,
				})
			: null;

	const rolloutTimer = rollout
		? setInterval(() => {
				void rollout
					.tick()
					.catch((error: unknown) => log.error({ err: error }, "rollout.tickFailed"));
			}, config.UPDATE_POLL_MINUTES * 60_000)
		: null;

	rolloutTimer?.unref?.();

	const poolTimer = cloudflare?.managesPools
		? setInterval(() => {
				if (!deps.isMain()) {
					return;
				}

				void registry
					.list()
					.then((nodes) => cloudflare.syncPools(nodes))
					.catch((error: unknown) => log.warn({ err: error }, "cloudflare.syncFailed"));
			}, POOL_SYNC_MS)
		: null;

	poolTimer?.unref?.();

	const kuma =
		mainCapable && config.KUMA_URL && config.KUMA_USERNAME && config.KUMA_PASSWORD
			? connectKuma({
					url: config.KUMA_URL,
					username: config.KUMA_USERNAME,
					password: config.KUMA_PASSWORD,
					log,
				})
			: null;

	let remoteWriteUrl = config.PROMETHEUS_REMOTE_WRITE_URL ?? null;
	const statusHost = config.KUMA_PUBLIC_URL ? new URL(config.KUMA_PUBLIC_URL).hostname : null;

	const kumaSync = kuma
		? createKumaSync({
				api: kuma,
				slug: config.KUMA_STATUS_SLUG,
				title: "Colibri status",
				statusHost,
				css: () => readFile(resolve(config.ANSIBLE_DIR, "../uptime-kuma/status.css"), "utf8"),
				logo: async () =>
					`data:image/png;base64,${(await readFile(resolve(config.ANSIBLE_DIR, "../uptime-kuma/logo.png"))).toString("base64")}`,
				apiUrl: config.PUBLIC_URL,
				log,
			})
		: null;

	const kumaTimer = kumaSync
		? setInterval(() => {
				if (!deps.isMain()) {
					return;
				}

				void registry
					.list()
					.then((nodes) => kumaSync.sync(nodes))
					.catch((error: unknown) => log.warn({ err: error }, "kuma.syncFailed"));
			}, POOL_SYNC_MS)
		: null;

	kumaTimer?.unref?.();

	const localUrl = config.LOCAL_POSTGRES_URL ?? config.DATABASE_READ_URL ?? null;

	const localIsPrimary = async (): Promise<boolean> => {
		return localUrl ? isPrimaryAt(localUrl) : false;
	};

	const handover =
		roles.has("failover") && !roles.has("main")
			? createHandover({
					registry,
					self: ctx.nodeId,
					version: address.version,
					yieldMain: deps.yieldMain,
					busy: () => rollout?.running ?? false,
					holdsPrimary: localIsPrimary,
					log,
				})
			: null;

	const handoverTimer = handover
		? setInterval(() => {
				if (!deps.isMain() || ctx.drain.draining) {
					return;
				}

				void handover
					.tick()
					.catch((error: unknown) => log.warn({ err: error }, "main.handBackCheckFailed"));
			}, HANDOVER_CHECK_MS)
		: null;

	handoverTimer?.unref?.();

	const postgresUrl = ctx.database.dialect === "postgres" ? config.DATABASE_URL : null;

	ctx.primaryGate.confirmed = postgresUrl
		? createPrimaryCheck({
				nodeId: ctx.nodeId,
				databaseUrl: postgresUrl,
				primaryUrl: () => ctx.database.primaryUrl(),
				nodes: () => registry.list(),
			})
		: async () => true;

	const databaseHosts = postgresUrl
		? parsePostgresUrl(postgresUrl).hosts.map((entry) => entry.host)
		: null;

	const ownTailnetHost = new URL(address.tailnetUrl).hostname;

	const rejoin = ansible
		? async (node: NodeRow | null, primaryHosts: string[]) => {
				const self = node === null;
				const host = self ? ownTailnetHost : new URL(node.tailnetUrl).hostname;

				const result = await ansible.run({
					playbook: "rejoin-replica",
					host,
					vars: {
						primary_hosts: primaryHosts.join(","),
						stack_dir: self ? config.STACK_DIR : "/opt/colibri",
						detach: self,
					},
				});

				if (!result.ok) {
					log.error(
						{ node: node?.id ?? ctx.nodeId, tail: result.tail.slice(-10) },
						"failover.rejoinFailed",
					);
				}

				return result.ok;
			}
		: undefined;

	const failoverWatch =
		roles.has("failover") && localUrl && postgresUrl
			? createFailoverWatch({
					nodeId: ctx.nodeId,
					localUrl,
					databaseUrl: postgresUrl,
					afterMs: config.FAILOVER_AFTER_SECONDS * 1_000,
					primary: () => primaryWatch?.downSince ?? null,
					nodes: () => registry.list(),
					ask: (node) => askAlive(node),
					onPromoted: () => log.warn({ node: ctx.nodeId }, "failover.nowPrimary"),
					log,
				})
			: null;

	void failoverWatch?.refresh();

	const failoverTimer = failoverWatch
		? setInterval(() => void failoverWatch.tick(), FAILOVER_CHECK_MS)
		: null;

	failoverTimer?.unref?.();

	const fencing =
		mainCapable && localUrl && postgresUrl
			? createFencing({
					nodeId: ctx.nodeId,
					localUrl,
					databaseUrl: postgresUrl,
					ownTailnetHost,
					isMain: deps.isMain,
					nodes: () => registry.list(),
					...(rejoin ? { rejoin } : {}),
					log,
				})
			: null;

	if (fencing) localBehind = fencing.behind;

	const fencingTimer = fencing
		? setInterval(() => {
				void fencing
					.tick()
					.catch((error: unknown) => log.warn({ err: error }, "failover.fenceCheckFailed"));
			}, FENCE_CHECK_MS)
		: null;

	fencingTimer?.unref?.();

	const heartbeat = setInterval(() => {
		void registry
			.heartbeat(ctx.nodeId, { ...deps.load(), version: address.version, databaseHosts })
			.catch((error: unknown) => log.warn({ err: error }, "cluster.heartbeatFailed"));
	}, HEARTBEAT_MS);

	heartbeat.unref?.();

	const failbackDeps = (databaseUrl: string): FailbackDeps => {
		return {
			self: ctx.nodeId,
			localUrl,
			databaseUrl,
			nodes: () => registry.list(),
			yieldMain: deps.yieldMain,
			log,
			version: address.version,
			rollouts: {
				running: () => rollout?.running ?? false,
				rolloutPaused: () => registry.rolloutPaused(),
				pauseRollout: () => registry.pauseRollout(),
				resumeRollout: () => registry.resumeRollout(),
			},
			busy: clusterBusy,
		};
	};

	const orderDeps = (background?: (work: Promise<unknown>) => void): OrderDeps => {
		return {
			registry,
			self: ctx.nodeId,
			send,
			parkSelf: deps.onNetworkPark,
			restartSelf: () => {
				setTimeout(deps.onResume, SELF_RESTART_DELAY_MS);
			},
			...(ansible ? { ansible } : {}),
			...(rollout
				? {
						rollout: {
							running: () => rollout.running,
							hurry: (graceMinutes: number) => rollout.hurry(graceMinutes),
							now: (graceMinutes: number, restart: boolean) =>
								rollout
									.tick({ graceMinutes, restartAll: restart })
									.catch((error: unknown) => log.error({ err: error }, "rollout.tickFailed")),
						},
					}
				: {}),
			...(postgresUrl
				? {
						backup: {
							vars: () => ({
								stack_dir: config.STACK_DIR,
								db_user: databaseParts(postgresUrl).db_user,
							}),
						},
						failback: {
							run: (target: string | undefined, force: boolean) =>
								runFailback(failbackDeps(postgresUrl), target, { force }),
							check: async (target: string | undefined) => {
								const plan = await checkSwitchover(failbackDeps(postgresUrl), target);

								return {
									ok: blocking(plan.checks, false).length === 0,
									message: `${plan.target ?? ""}\n${formatChecks(plan.checks)}`,
								};
							},
						},
					}
				: {}),
			...(cloudflare
				? {
						dns: {
							put: (node, host, ip) => cloudflare.putNodeRecord(node, host, ip),
							remove: (host) => cloudflare.removeNodeRecord(host),
							alias: (host, target) => cloudflare.putAlias(host, target),
						},
					}
				: {}),
			provisioning: {
				missing: (nodeRoles) => missingForProvisioning(config, nodeRoles),
				vars: async (target) =>
					provisionVars(
						config,
						{
							tailnetUrl: address.tailnetUrl,
							standbyHosts: (await registry.list())
								.filter(
									(node) =>
										node.id !== target.node &&
										node.id !== ctx.nodeId &&
										node.state !== "retired" &&
										(node.roles.includes("main") || node.roles.includes("failover")),
								)
								.map((node) => new URL(node.tailnetUrl).hostname),
						},
						target,
						await readBackupKeys(config.BACKUP_SSH_KEY_FILE),
					),
				removeNode: (id) => registry.remove(id),
				spreadDatabaseHosts: async () => {
					if (!ansible) return [];

					const nodes = (await registry.list()).filter((node) => node.state !== "retired");
					const failed: string[] = [];

					for (const run of databaseHostRuns(config, nodes, ctx.nodeId)) {
						const result = await ansible.run({
							playbook: "database-hosts",
							host: run.host,
							vars: run.vars,
						});

						if (!result.ok) {
							log.warn({ node: run.node }, "failover.databaseHostsFailed");
							failed.push(run.node);
						}
					}

					return failed;
				},
			},
			monitoring: {
				vars: () =>
					config.GRAFANA_ADMIN_PASSWORD
						? {
								grafana_admin_password: config.GRAFANA_ADMIN_PASSWORD,
								alert_webhook_url: config.ALERT_WEBHOOK_URL ?? "",
								grafana_image: config.GRAFANA_IMAGE,
								prometheus_image: config.PROMETHEUS_IMAGE,
								loki_image: config.LOKI_IMAGE,
								stack_dir: config.STACK_DIR,
							}
						: null,
				remoteWriteUrl: () => remoteWriteUrl,
				setRemoteWriteUrl: async (url) => {
					await ctx.clusterConfig.set("PROMETHEUS_REMOTE_WRITE_URL", url);
					remoteWriteUrl = url;
				},
				deployed: async () => {
					await storeMonitoringFingerprint(await currentMonitoringFingerprint());
				},
				alloyVars: (node, self, url) => ({
					remote_write_url: url,
					alloy_image: config.ALLOY_IMAGE,
					postgres: self || needsPostgres(node.roles),
					probes: self,
					stack_dir: self ? config.STACK_DIR : "/opt/colibri",
				}),
			},
			status: {
				host: statusHost,
				vars: (node) =>
					statusHost
						? {
								kuma_image: config.KUMA_IMAGE,
								status_host: statusHost,
								stack_dir: node.self ? config.STACK_DIR : "/opt/colibri",
							}
						: null,
			},
			background:
				background ??
				((work) => {
					void work.catch((error: unknown) => log.warn({ err: error }, "ansible.runFailed"));
				}),
		};
	};

	onJoined = (nodeId) => {
		void startAlloyOnJoin(orderDeps(), nodeId).then(
			(result) => {
				if (result && !result.ok) {
					log.warn({ node: nodeId, code: result.code }, "monitoring.alloyFailed");
				}
			},
			(error: unknown) => log.warn({ node: nodeId, err: error }, "monitoring.alloyFailed"),
		);
	};

	const monitoringPaths = [
		resolve(config.ANSIBLE_DIR, "../observability"),
		resolve(config.ANSIBLE_DIR, "templates/monitoring-compose.yml.j2"),
		resolve(config.ANSIBLE_DIR, "templates/contact-points.yml.j2"),
		resolve(config.ANSIBLE_DIR, "playbooks/monitoring.yml"),
		resolve(config.ANSIBLE_DIR, "playbooks/alloy.yml"),
	];

	const currentMonitoringFingerprint = () => {
		return monitoringFingerprint(monitoringPaths, {
			grafana_admin_password: config.GRAFANA_ADMIN_PASSWORD ?? "",
			alert_webhook_url: config.ALERT_WEBHOOK_URL ?? "",
			grafana_image: config.GRAFANA_IMAGE,
			prometheus_image: config.PROMETHEUS_IMAGE,
			loki_image: config.LOKI_IMAGE,
			alloy_image: config.ALLOY_IMAGE,
		});
	};

	const storeMonitoringFingerprint = async (fingerprint: string): Promise<void> => {
		const row = {
			key: MONITORING_FINGERPRINT_KEY,
			value: fingerprint,
			updatedAt: new Date().toISOString(),
		};

		await ctx.database.db
			.insert(ctx.database.tables.serviceState)
			.values(row)
			.onConflictDoUpdate({ target: ctx.database.tables.serviceState.key, set: row });
	};

	const monitoringSync =
		roles.has("main") && ansible && config.GRAFANA_ADMIN_PASSWORD
			? createMonitoringSync({
					fingerprint: currentMonitoringFingerprint,
					stored: async () => {
						const [row] = await ctx.database.db
							.select()
							.from(ctx.database.tables.serviceState)
							.where(eq(ctx.database.tables.serviceState.key, MONITORING_FINGERPRINT_KEY))
							.limit(1);

						return row?.value ?? null;
					},
					store: storeMonitoringFingerprint,
					target: async () => {
						if (!remoteWriteUrl) {
							return null;
						}

						const host = new URL(remoteWriteUrl).hostname;

						const node = (await registry.list()).find(
							(entry) => entry.state !== "retired" && new URL(entry.tailnetUrl).hostname === host,
						);

						return node?.id ?? null;
					},
					deploy: async (node) => {
						let work: Promise<unknown> | null = null;

						const result = await handleOrder(
							orderDeps((started) => {
								work = started;
							}),
							{ kind: "deployMonitoring", id: randomUUID(), node },
						);

						if (!result.ok || !work) {
							return false;
						}

						const outcome = (await (work as Promise<unknown>).catch(() => null)) as {
							ok?: boolean;
						} | null;

						return outcome?.ok === true;
					},
					log,
				})
			: null;

	return {
		parked,
		report: (frame) => {
			link?.send(frame);
		},
		setState: (next, drainDeadline) => registry.setState(ctx.nodeId, next, drainDeadline),
		order: async (order) => {
			if (!deps.isMain()) {
				return;
			}

			const result = await handleOrder(orderDeps(), order);

			log.info(
				{ ...result, kind: order.kind, ...("node" in order ? { node: order.node } : {}) },
				"cluster.order",
			);

			ctx.announce.clusterOrderResult(result);
		},
		becameMain: async () => {
			invitedUntil = 0;
			ctx.writeProxy?.tookMain();
			await registry.claimMain(ctx.nodeId);
			void monitoringSync?.sync();
		},
		releasedMain: () => {
			control?.dropLinks();
		},
		checkForUpdate: () => {
			void rollout
				?.tick()
				.catch((error: unknown) => log.error({ err: error }, "rollout.tickFailed"));
		},
		mayTakeMain,
		inviteToMain: (target) => {
			control?.send(target, { t: "takeMain" });
		},
		stop: async () => {
			clearInterval(heartbeat);
			primaryWatch?.stop();

			if (failoverTimer) clearInterval(failoverTimer);
			if (fencingTimer) clearInterval(fencingTimer);
			if (rolloutTimer) clearInterval(rolloutTimer);
			if (poolTimer) clearInterval(poolTimer);
			if (kumaTimer) clearInterval(kumaTimer);
			if (handoverTimer) clearInterval(handoverTimer);

			kuma?.close();
			ctx.writeProxy?.stop();
			link?.stop();
			await control?.close();
		},
	};
};
