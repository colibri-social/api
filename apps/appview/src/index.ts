import type { AdvisoryLock } from "@colibri-social/appview-db";
import { asDid, asSpaceRef } from "@colibri-social/lexicons";
import { parseSpaceRef } from "@colibri-social/space";
import type { VoiceSfuStats } from "@colibri-social/voice";
import { lt } from "drizzle-orm";
import { ActivitySweeper } from "./activity.js";
import { busAnnouncer, type EventMessage } from "./announce.js";
import { BlocklistEnforcer } from "./blocklist/enforcer.js";
import { LabelerStream } from "./blocklist/labeler-stream.js";
import { createBlockedHostStore } from "./blocklist/store.js";
import { type BridgeCount, type BridgeStats, createBridgeStats } from "./bridge-stats.js";
import { type EventBus, memoryBus, postgresBus } from "./bus.js";
import { healCategoryOrders } from "./category-order.js";
import { resolveClusterEnv } from "./cluster/boot.js";
import { type MainJobs, mainJobsSlot } from "./cluster/main-jobs.js";
import { createMainRole } from "./cluster/main-role.js";
import { type ClusterNode, startClusterNode } from "./cluster/node.js";
import { parkedState } from "./cluster/orders.js";
import type { DrainMode } from "./cluster/protocol.js";
import { describeConfig, loadConfig } from "./config.js";
import { type AppContext, createContext } from "./context.js";
import { seedDefaultCommunityGrants } from "./default-community.js";
import { drainGraceMs, eventsHandoffMs, hasPeers, waitForConnections } from "./drain.js";
import { eventDelivery } from "./event-delivery.js";
import { backfillHostRecords } from "./federation/host-records.js";
import { HandOverSweeper, hostIdentityChanged } from "./hand-overs.js";
import { healOwnerRolePermissions } from "./heal.js";
import { createHeldHints } from "./held-hints.js";
import { Jetstream } from "./jetstream.js";
import { startLoadShedding } from "./load-shedding.js";
import { createLoadWatch } from "./load-watch.js";
import { claimClockId, MAIN_LOCK_KEY, migrateUnderLock } from "./locks.js";
import { createLogger } from "./logger.js";
import { observe, startMetrics } from "./metrics.js";
import { migrationJobs } from "./migrations.js";
import { NotificationPruner } from "./notification-prune.js";
import { createOpenRenewals } from "./open-renewals.js";
import { createPdsSoftware } from "./pds-software.js";
import { createPdsStats } from "./pds-stats.js";
import { connectPipeline } from "./pipeline.js";
import { PolyfillBlobSweeper } from "./polyfill/blobs.js";
import { createPolyfillUsage } from "./polyfill/usage.js";
import { resyncBrokenCids } from "./resync-broken-cids.js";
import { heapSamples, observeDatabasePools } from "./runtime-gauges.js";
import { installFatalHandlers, startErrorReporting, stopErrorReporting } from "./sentry.js";
import { createAppServer } from "./server.js";
import { createStallProfiler } from "./stall-profiler.js";
import { handOverPendingWrites } from "./sync-handover.js";
import { threadConfigs } from "./sync-thread/config.js";
import { inProcessRunner, type SyncRunner, threadRunner } from "./sync-thread/runner.js";
import { startTelemetry } from "./telemetry.js";
import { createUserCount, type UserWindow } from "./user-count.js";
import { resolveVersion } from "./version.js";
import type { ParticipantRow } from "./voice-calls.js";
import { EventServer } from "./ws/events.js";
import { VoiceServer } from "./ws/voice.js";

const SHUTDOWN_DEADLINE_MS = 15_000;
const SLOW_SHUTDOWN_STEP_MS = 2_000;

const UPDATE_HOLD_MS = 15 * 60_000;

const PRESENCE_RECONCILE_MS = 60_000;

const DELIVERY_RUN_MS = 15_000;

const EVENT_PAYLOAD_TTL_MS = 10 * 60_000;

const announceVoiceLeaves = (ctx: AppContext, rows: readonly ParticipantRow[]): void => {
	for (const row of rows) {
		ctx.announce.toCommunity(parseSpaceRef(row.channel).authority, {
			$type: "social.colibri.beta.sync.defs#voiceEvent",
			event: "leave",
			channel: asSpaceRef(row.channel),
			did: asDid(row.did),
		});
	}
};

const sweepVoiceParticipants = async (ctx: AppContext): Promise<void> => {
	announceVoiceLeaves(ctx, await ctx.voiceCalls.sweep());
};

const startMainJobs = async (
	ctx: AppContext,
	events: EventServer,
	sync: SyncRunner,
): Promise<MainJobs> => {
	const enforcer = new BlocklistEnforcer(ctx);

	const labelerStream = ctx.config.LABELER_DID
		? new LabelerStream({
				labeler: ctx.config.LABELER_DID,
				identity: ctx.identity,
				store: createBlockedHostStore(ctx.database),
				isProtected: (host) => ctx.blocklist?.isProtected(host) ?? false,
				log: ctx.log,
				onChanged: () => {
					ctx.announce.blocklistChanged();
					enforcer.schedule();
				},
			})
		: null;

	const jetstream = new Jetstream(ctx, {
		onIdentity: (did, previousPds) => {
			void ctx.identity
				.forget(did)
				.catch((error: unknown) => ctx.log.warn({ did, err: error }, "identity.forgetFailed"));

			ctx.sync.identityChanged(did);

			if (previousPds) {
				void enforcer
					.identityChanged(did, previousPds)
					.catch((error: unknown) =>
						ctx.log.warn({ did, err: error }, "blocklist.identityCheckFailed"),
					);
			}

			void hostIdentityChanged(ctx, did).catch((error: unknown) =>
				ctx.log.warn({ did, err: error }, "community.hostCheckFailed"),
			);
		},
	});

	const activities = new ActivitySweeper(ctx);
	const handOvers = new HandOverSweeper(ctx);
	const notificationPruner = new NotificationPruner(ctx);

	const polyfillBlobSweeper = new PolyfillBlobSweeper({
		index: ctx.polyfillBlobs.index,
		bucket: ctx.polyfillBlobs.ownBucket,
		log: ctx.log,
	});

	sync.start();

	await jetstream.start();
	activities.start();
	handOvers.start();
	notificationPruner.start();
	polyfillBlobSweeper.start();
	labelerStream?.start();
	enforcer.start();

	const telemetry = startTelemetry({
		database: ctx.database,
		log: ctx.log,
		enabled: ctx.config.telemetryEnabled,
		url: ctx.config.COLIBRI_TELEMETRY_URL,
		version: resolveVersion(),
		flavor: ctx.config.APPVIEW_FLAVOR,
		roles: ctx.config.ROLES,
		voice: ctx.config.VOICE_ENABLED,
		nodes: async () =>
			ctx.clustered
				? (await ctx.registry.list()).filter((node) => node.state !== "retired").length
				: 1,
	});

	void healOwnerRolePermissions(ctx).catch((error: unknown) =>
		ctx.log.warn({ err: error }, "heal.ownerPermissionsSweepFailed"),
	);

	void healCategoryOrders(ctx).catch((error: unknown) =>
		ctx.log.warn({ err: error }, "heal.categoryOrdersSweepFailed"),
	);

	void seedDefaultCommunityGrants(ctx).catch((error: unknown) =>
		ctx.log.warn({ err: error }, "defaultCommunity.seedFailed"),
	);

	void backfillHostRecords(ctx).catch((error: unknown) =>
		ctx.log.warn({ err: error }, "federation.hostRecordsSweepFailed"),
	);

	void resyncBrokenCids(ctx.database, ctx.sync, ctx.log).catch((error: unknown) =>
		ctx.log.warn({ err: error }, "heal.brokenCidResyncFailed"),
	);

	void migrationJobs(ctx)
		.resume()
		.catch((error: unknown) => ctx.log.warn({ err: error }, "migration.resumeFailed"));

	const housekeeping = setInterval(() => {
		void events
			.reconcilePresence()
			.catch((error: unknown) => ctx.log.warn({ err: error }, "presence.reconcileFailed"));

		void sweepVoiceParticipants(ctx).catch((error: unknown) =>
			ctx.log.warn({ err: error }, "voice.sweepFailed"),
		);

		const { db, tables } = ctx.database;
		const before = new Date(Date.now() - EVENT_PAYLOAD_TTL_MS).toISOString();

		void db
			.delete(tables.eventPayloads)
			.where(lt(tables.eventPayloads.createdAt, before))
			.catch((error: unknown) => ctx.log.warn({ err: error }, "bus.payloadCleanupFailed"));
	}, PRESENCE_RECONCILE_MS);

	housekeeping.unref?.();

	const deliveries = setInterval(() => {
		void ctx.deliveries
			.run()
			.catch((error: unknown) => ctx.log.warn({ err: error }, "federation.deliveryRunFailed"));
	}, DELIVERY_RUN_MS);

	deliveries.unref?.();

	return {
		stop: async () => {
			clearInterval(housekeeping);
			clearInterval(deliveries);
			notificationPruner.stop();
			polyfillBlobSweeper.stop();
			telemetry.stop();

			const syncStopped = sync.stop();

			await jetstream.stop();
			await labelerStream?.stop();
			await enforcer.stop();
			await activities.stop();
			await handOvers.stop();
			await syncStopped;
		},
	};
};

const WRITE_MODES = { normal: 0, queued: 1, readOnly: 2 } as const;

const VOICE_STATS_TTL_MS = 5_000;

const observeNode = (ctx: AppContext, events: EventServer, voice: VoiceServer): void => {
	let voiceStats: { at: number; stats: Promise<VoiceSfuStats | null> } | null = null;

	const sfuStats = (): Promise<VoiceSfuStats | null> => {
		if (!ctx.voice) {
			return Promise.resolve(null);
		}

		if (!voiceStats || Date.now() - voiceStats.at > VOICE_STATS_TTL_MS) {
			voiceStats = { at: Date.now(), stats: ctx.voice.stats().catch(() => null) };
		}

		return voiceStats.stats;
	};

	const version = resolveVersion();

	observe("buildInfo", () => [{ value: 1, attributes: { version } }]);

	observeDatabasePools(ctx.database);

	observe("connections", () => [
		{ value: events.connectionCount, attributes: { kind: "events" } },
		{ value: voice.connectionCount, attributes: { kind: "voice" } },
	]);

	observe("drainState", () => [{ value: ctx.drain.parked ? 2 : ctx.drain.draining ? 1 : 0 }]);
	observe("writeMode", () => [{ value: WRITE_MODES[ctx.writeProxy?.mode ?? "normal"] }]);
	observe("writeQueue", () => [{ value: ctx.writeProxy?.waiting ?? 0 }]);

	observe("processMemory", () => [
		{ value: process.memoryUsage.rss(), attributes: { kind: "rss" } },
		...heapSamples(),
	]);

	const polyfillUsage = createPolyfillUsage(ctx.database);

	observe("polyfillUsers", async () =>
		(await polyfillUsage.read()).users.map((row) => ({
			value: row.count,
			attributes: { mode: row.mode },
		})),
	);

	observe("polyfillBlobs", async () => [
		{
			value: (await polyfillUsage.read()).blobs,
		},
	]);

	observe("polyfillBytes", async () => {
		const usage = await polyfillUsage.read();

		return [
			{ value: usage.blobBytes, attributes: { kind: "blobs" } },
			{ value: usage.recordBytes, attributes: { kind: "records" } },
		];
	});

	const userCount = createUserCount(ctx.database);

	observe("users", async () => {
		const users = await userCount.read();

		return [
			{ value: users.total, attributes: { window: "all" } },
			{ value: users.online, attributes: { window: "online" } },
			...(Object.keys(users.active) as UserWindow[]).map((window) => ({
				value: users.active[window],
				attributes: { window },
			})),
		];
	});

	const pdsStats = createPdsStats(ctx.database, {
		lookup: createPdsSoftware().lookup,
	});

	observe("pdsAccounts", () =>
		pdsStats.read().map((row) => ({
			value: row.count,
			attributes: { software: row.software, operator: row.operator },
		})),
	);

	const bridgeStats = createBridgeStats(ctx.database);

	const perBridge = async (pick: (stats: BridgeStats) => BridgeCount[]) => {
		const stats = await bridgeStats.read();
		const counts = new Map(stats.registrations.map((row) => [row.bridge, 0]));

		for (const row of pick(stats)) counts.set(row.bridge, row.count);

		return [...counts].map(([bridge, value]) => ({ value, attributes: { bridge } }));
	};

	observe("bridgeRegistrations", async () =>
		(await bridgeStats.read()).registrations.map((row) => ({
			value: row.count,
			attributes: { bridge: row.bridge, platform: row.platform, state: row.state },
		})),
	);

	observe("bridgeRegistrationsWithoutRooms", () => perBridge((stats) => stats.withoutRooms));
	observe("bridgeBackfillsStalled", () => perBridge((stats) => stats.stalledBackfills));

	observe("bridgeBackfills", async () =>
		(await bridgeStats.read()).backfills.map((row) => ({
			value: row.count,
			attributes: { bridge: row.bridge, state: row.state },
		})),
	);

	if (!ctx.voice) {
		return;
	}

	observe("voiceCalls", async () => [{ value: (await sfuStats())?.calls ?? 0 }]);
	observe("voiceParticipants", async () => [{ value: (await sfuStats())?.participants ?? 0 }]);

	observe("sfuWorkerCpu", async () =>
		((await sfuStats())?.workers ?? []).map((usage) => ({
			value: usage.cpuSeconds,
			attributes: { worker: usage.worker },
		})),
	);

	observe("sfuBitrate", async () => {
		const transports = (await sfuStats())?.transports ?? [];

		return [
			{
				value: transports.reduce((total, sample) => total + sample.recvBitrate, 0),
				attributes: { direction: "in" },
			},
			{
				value: transports.reduce((total, sample) => total + sample.sendBitrate, 0),
				attributes: { direction: "out" },
			},
		];
	});

	observe("sfuPacketLoss", async () => {
		const samples = (await sfuStats())?.packetLoss ?? [];

		return [
			{
				value: Math.max(0, ...samples.map((sample) => sample.received)),
				attributes: { direction: "in" },
			},
			{
				value: Math.max(0, ...samples.map((sample) => sample.sent)),
				attributes: { direction: "out" },
			},
		];
	});

	observe("sfuTransports", async () => {
		const states = new Map<string, number>();

		for (const sample of (await sfuStats())?.transports ?? []) {
			states.set(sample.iceState, (states.get(sample.iceState) ?? 0) + 1);
		}

		return [...states].map(([state, value]) => ({ value, attributes: { ice: state } }));
	});

	const grouped = <T>(
		samples: readonly T[],
		labels: (sample: T) => Record<string, string>,
		fold: (current: number | undefined, sample: T) => number,
	) => {
		const groups = new Map<string, { value: number; attributes: Record<string, string> }>();

		for (const sample of samples) {
			const attributes = labels(sample);
			const key = JSON.stringify(attributes);

			groups.set(key, { value: fold(groups.get(key)?.value, sample), attributes });
		}

		return [...groups.values()];
	};

	observe("sfuVideoProducers", async () =>
		grouped(
			(await sfuStats())?.video.producers ?? [],
			({ source, codec, demand }) => ({ source, codec, demand }),
			(count) => (count ?? 0) + 1,
		),
	);

	observe("sfuVideoIngress", async () =>
		grouped(
			(await sfuStats())?.video.producers ?? [],
			({ source, codec }) => ({ source, codec }),
			(total, sample) => (total ?? 0) + sample.bitrate,
		),
	);

	observe("sfuVideoScore", async () =>
		grouped(
			(await sfuStats())?.video.producers ?? [],
			({ source }) => ({ source }),
			(lowest, sample) => Math.min(lowest ?? 10, sample.score),
		),
	);

	observe("sfuVideoConsumers", async () =>
		grouped(
			(await sfuStats())?.video.consumers ?? [],
			({ source, layer }) => ({ source, layer }),
			(count) => (count ?? 0) + 1,
		),
	);
};

const main = async (): Promise<void> => {
	const loaded = loadConfig(
		await resolveClusterEnv(process.env, {
			log: (message) => process.stderr.write(`cluster: ${message}\n`),
		}),
	);

	const { main: config, sync: syncConfig } = threadConfigs(loaded);

	installFatalHandlers(createLogger(config));

	const reporting = startErrorReporting(config, `appview@${resolveVersion()}`);
	const ctx = await createContext(config);

	ctx.log.info({ errorReporting: reporting ? "enabled" : "disabled" }, "config.sentry");

	for (const [name, value] of Object.entries(describeConfig(config))) {
		ctx.log.info({ [name]: value }, `config.${name}`);
	}

	const roles = new Set(config.ROLES);

	ctx.log.info({ roles: [...roles] }, "config.roles");

	const bus: EventBus<EventMessage> =
		ctx.database.dialect === "postgres"
			? await postgresBus<EventMessage>({
					url: config.DATABASE_URL,
					nodeId: ctx.nodeId,
					database: ctx.database,
					log: ctx.log,
					kindOf: (message) => message.t,
				})
			: memoryBus<EventMessage>(ctx.nodeId, ctx.log, {
					kindOf: (message) => message.t,
				});

	const stallProfiler = config.STALL_PROFILER ? createStallProfiler({ log: ctx.log }) : null;

	ctx.load = createLoadWatch({
		busStallMs: bus.stalledMs,
		onLag: (lagMs) => void stallProfiler?.record(lagMs),
	});

	ctx.announce = busAnnouncer(bus);
	ctx.rateLimitReporter.attach(ctx.announce);
	ctx.authzChanges.route((change) => bus.publish({ t: "authz", change }));

	const clockLock: AdvisoryLock | null = await claimClockId(ctx.database);

	if (!clockLock) {
		ctx.log.warn("notifications.clockIdUnclaimed");
	}

	const server = createAppServer(ctx, { api: roles.has("api") });
	let holdsMain = false;

	const events = new EventServer(ctx, { isMain: () => holdsMain });
	const voice = new VoiceServer(ctx);

	ctx.voiceRoster = voice;

	let yieldMainTo: (target: string) => Promise<boolean> = async () => {
		return false;
	};

	let cluster: ClusterNode | null = null;
	let onDrainOrder: (mode: DrainMode, graceMinutes: number | undefined) => void = () => {};
	let onResumeOrder: () => void = () => {};
	let onNetworkParkOrder: (graceMinutes: number | undefined) => void = () => {};

	cluster = await startClusterNode({
		ctx,
		roles,
		isMain: () => holdsMain,
		load: () => ({
			connections: events.connectionCount + voice.connectionCount,
			activeCalls: ctx.voice?.channels.length ?? 0,
		}),
		onDrain: (mode, graceMinutes) => onDrainOrder(mode, graceMinutes),
		onResume: () => onResumeOrder(),
		onNetworkPark: (graceMinutes) => onNetworkParkOrder(graceMinutes),
		onWriteMode: (mode) => events.announceWriteState(mode),
		yieldMain: (target) => yieldMainTo(target),
		app: server.router,
	});

	const metricsHandle =
		config.METRICS_PORT > 0
			? startMetrics({
					host: config.METRICS_HOST,
					port: config.METRICS_PORT,
					attributes: { node: ctx.nodeId, region: config.NODE_REGION ?? "default" },
				})
			: null;

	observeNode(ctx, events, voice);

	let networkParked = cluster
		? await ctx.registry.networkParked().catch((error: unknown) => {
				ctx.log.warn({ err: error }, "cluster.networkStateFailed");

				return false;
			})
		: false;

	if (cluster?.parked) {
		ctx.drain.park();
		ctx.log.warn({ node: ctx.nodeId, networkParked }, "node.parked");
	}

	const sync = config.SYNC_THREAD
		? threadRunner({
				ctx,
				config: syncConfig,
				onDied: (error) => {
					ctx.log.error({ err: error }, "syncThread.died");
					void shutdown("sync-thread-died", 1);
				},
			})
		: inProcessRunner(ctx);

	ctx.blocklist?.subscribe(() => {
		for (const server of [events, voice]) {
			void server
				.disconnectBlocked()
				.catch((error: unknown) => ctx.log.warn({ err: error }, "blocklist.disconnectFailed"));
		}
	});

	const canBecomeMain = roles.has("main") || roles.has("failover");
	const heldHints = canBecomeMain ? createHeldHints() : undefined;
	const heldRenewals = canBecomeMain ? createOpenRenewals() : undefined;

	const stopDelivery = bus.subscribe(
		eventDelivery({
			ctx,
			events,
			authz: (change) => {
				ctx.authzChanges.deliver(change);
				sync.authzChanged(change);
			},
			blocklist: async () => {
				sync.blocklistChanged();
				await ctx.blocklist?.reload();
			},
			isMain: () => holdsMain,
			heldHints,
			heldRenewals,
			voice: (command) => voice.apply(command),
			cluster: async (order) => cluster?.order(order),
		}),
	);

	if (ctx.voice) {
		await ctx.voiceCalls
			.forgetNode()
			.then((rows) => announceVoiceLeaves(ctx, rows))
			.catch((error: unknown) => ctx.log.warn({ err: error }, "voice.forgetNodeFailed"));
	}

	const disconnectPipeline = connectPipeline({ ctx });

	const http = server.listen(config.PORT, () => {
		ctx.log.info({ port: config.PORT, host: config.HOST }, "listening");
	});

	const stopShedding =
		roles.has("live") && !ctx.drain.parked && ctx.load
			? startLoadShedding({
					watch: ctx.load,
					events,
					peers: () => hasPeers(ctx.database, ctx.nodeId),
					log: ctx.log,
				})
			: () => {};

	if (roles.has("live") && !ctx.drain.parked) {
		events.attach(http);
	}

	if (roles.has("voice") && !ctx.drain.parked) {
		voice.attach(http);
	}

	const mainJobs = mainJobsSlot(() => startMainJobs(ctx, events, sync));
	let shuttingDown = false;
	let skipDrain: () => void = () => {};

	const drainSkipped = new Promise<void>((resolve) => {
		skipDrain = resolve;
	});

	let runningStep: string | null = null;

	const step = async (name: string, run: () => unknown): Promise<void> => {
		const startedAt = Date.now();

		runningStep = name;

		try {
			await run();
		} catch (error) {
			ctx.log.error({ step: name, err: error }, "shutdown.step-failed");
		} finally {
			const tookMs = Date.now() - startedAt;

			if (tookMs >= SLOW_SHUTDOWN_STEP_MS) {
				ctx.log.warn({ step: name, tookMs }, "shutdown.step-slow");
			}

			runningStep = null;
		}
	};

	const stopMainJobs = async (): Promise<void> => {
		await step("main-jobs", () => mainJobs.stop());
	};

	const connectionCount = () => {
		return events.connectionCount + voice.connectionCount;
	};

	let drainCutoff: Date | null = null;

	const peersAvailable = () => {
		return hasPeers(ctx.database, ctx.nodeId).catch((error: unknown) => {
			ctx.log.warn({ err: error }, "drain.peerCheckFailed");

			return false;
		});
	};

	const drain = async (graceMinutes = config.DRAIN_GRACE_MINUTES): Promise<void> => {
		const peers = await peersAvailable();
		const graceMs = drainGraceMs(graceMinutes, peers);
		const deadline = new Date(Date.now() + graceMs);
		const wasParked = ctx.drain.parked;

		drainCutoff = deadline;
		ctx.drain.begin(deadline);

		await step("main-lock", () => mainRole.pause());

		if (!wasParked) {
			await cluster
				?.setState("draining", deadline)
				.catch((error: unknown) => ctx.log.warn({ err: error }, "cluster.stateFailed"));
		}

		events.announceDrain(deadline);

		void voice
			.beginMigration(deadline)
			.catch((error: unknown) => ctx.log.error({ err: error }, "voice.migrationFailed"));

		ctx.log.info(
			{ peers, graceMs, deadline: deadline.toISOString(), connections: connectionCount() },
			"drain.started",
		);

		const handoff = setTimeout(() => events.closeForDrain(), eventsHandoffMs(deadline));

		const outcome = await waitForConnections({
			count: connectionCount,
			deadline: () => drainCutoff ?? deadline,
			skip: drainSkipped,
		});

		clearTimeout(handoff);
		ctx.log.info({ outcome, connections: connectionCount() }, "drain.finished");
	};

	const hurryDrain = async (graceMinutes: number): Promise<void> => {
		const current = drainCutoff;

		if (!current) {
			return;
		}

		const peers = await peersAvailable();
		const deadline = new Date(Date.now() + drainGraceMs(graceMinutes, peers));

		if (deadline >= current || drainCutoff !== current) {
			return;
		}

		drainCutoff = deadline;
		ctx.drain.shorten(deadline);
		events.announceDrain(deadline);

		await cluster
			?.setState("draining", deadline)
			.catch((error: unknown) => ctx.log.warn({ err: error }, "cluster.stateFailed"));

		ctx.log.info(
			{ graceMinutes, deadline: deadline.toISOString(), connections: connectionCount() },
			"drain.shortened",
		);
	};

	const shutdown = async (signal: string, exitCode = 0) => {
		if (shuttingDown) {
			ctx.log.warn({ signal }, "drain.skipped");
			skipDrain();

			return;
		}

		shuttingDown = true;

		ctx.log.info(
			{
				signal,
				connections: events.connectionCount,
				voiceConnections: voice.connectionCount,
			},
			"shutting down",
		);

		if (exitCode === 0) {
			await step("drain", () => drain());
		}

		const deadline = setTimeout(() => {
			ctx.log.error(
				{ deadlineMs: SHUTDOWN_DEADLINE_MS, step: runningStep },
				"shutdown.deadline-exceeded",
			);

			process.exit(1);
		}, SHUTDOWN_DEADLINE_MS);

		await step("cluster", async () => {
			if (!ctx.drain.parked) await cluster?.setState("down", null);

			await cluster?.stop();
		});

		await step("pipeline", () => void disconnectPipeline());
		await step("error-reporting", () => stopErrorReporting());
		await step("main-lock", () => mainRole.stop());
		await step("events", () => events.close());

		await step("bus", async () => {
			stopDelivery();
			stopShedding();
			ctx.load?.stop();
			await bus.close();
		});

		await step("clock", () => clockLock?.release());
		await step("voice", () => voice.close());
		await step("http", () => http.close());
		await step("metrics", () => metricsHandle?.stop());
		await step("context", () => ctx.close());

		clearTimeout(deadline);
		process.exit(exitCode);
	};

	const mainRole = createMainRole({
		lock: () => ctx.database.advisoryLock(MAIN_LOCK_KEY),
		canContend: () => !shuttingDown && (networkParked || !ctx.drain.draining),
		mayAcquire: () => cluster?.mayTakeMain() ?? Promise.resolve(true),
		invite: (target) => cluster?.inviteToMain(target),
		mainNode: async () => (await ctx.registry.mainNode())?.id ?? null,
		onAcquired: async () => {
			const migrated = await migrateUnderLock(ctx.database).catch((error: unknown) => {
				ctx.log.error({ err: error }, "migrations.failed");

				return null;
			});

			if (migrated === null) {
				void shutdown("migrations-failed", 1);

				return;
			}

			if (!migrated) {
				ctx.log.warn("migrations.deferredReadOnly");
			}

			holdsMain = true;

			await cluster
				?.becameMain()
				.catch((error: unknown) => ctx.log.warn({ err: error }, "cluster.claimMainFailed"));

			if (networkParked) {
				ctx.log.warn("main.networkParked");

				return;
			}

			await mainJobs.start();

			if (!holdsMain) {
				ctx.log.warn("main.releasedWhileStarting");
				await stopMainJobs();

				return;
			}

			const taken = heldHints?.applyTo(ctx.sync) ?? 0;

			if (taken > 0) ctx.log.info({ writes: taken }, "sync.pendingTakenOver");

			const renewals = heldRenewals?.applyTo(ctx.sync.renewLapsedRegistration) ?? 0;

			if (renewals > 0) ctx.log.info({ renewals }, "sync.renewalsTakenOver");

			cluster?.checkForUpdate();
		},
		onReleasing: async () => {
			holdsMain = false;
			cluster?.releasedMain();
			await stopMainJobs();
			handOverPendingWrites(ctx);
		},
		onLost: (error) => {
			holdsMain = false;
			sync.kill();
			ctx.log.error({ err: error }, "main.lost");
			void shutdown("main-lock-lost", 1);
		},
		log: ctx.log,
	});

	yieldMainTo = (target) => mainRole.yieldTo(target);

	if (canBecomeMain) {
		mainRole.contend();
	}

	let parking = false;

	onDrainOrder = (mode, graceMinutes) => {
		if (shuttingDown) {
			return;
		}

		if (parking) {
			if (graceMinutes !== undefined) void hurryDrain(graceMinutes);

			return;
		}

		parking = true;
		ctx.log.info({ mode, graceMinutes }, "node.parking");

		void (async () => {
			await step("drain", () => drain(graceMinutes));
			await step("events", () => events.close());
			await step("voice", () => voice.close());
			ctx.drain.park();

			if (mode === "update") {
				cluster?.report({ t: "drained", mode });
				ctx.log.info({ holdMs: UPDATE_HOLD_MS }, "node.awaitingUpdate");
				setTimeout(() => void shutdown("update-hold"), UPDATE_HOLD_MS).unref();

				return;
			}

			await step("park", () => cluster?.setState(parkedState(mode), null));
			cluster?.report({ t: "drained", mode });
			ctx.log.info({ mode }, "node.parked");
		})();
	};

	onNetworkParkOrder = (graceMinutes) => {
		networkParked = true;

		if (parking || shuttingDown) {
			return;
		}

		parking = true;
		ctx.log.info({ graceMinutes }, "node.networkParking");

		void (async () => {
			await step("drain", () => drain(graceMinutes));
			await step("events", () => events.close());
			await step("voice", () => voice.close());
			ctx.drain.park();
			await stopMainJobs();
			await step("park", () => cluster?.setState("maintenance", null));
			ctx.log.info("node.networkParked");
		})();
	};

	onResumeOrder = () => {
		ctx.log.info("node.resuming");
		void shutdown("resume");
	};

	process.on("SIGTERM", () => void shutdown("SIGTERM"));
	process.on("SIGINT", () => void shutdown("SIGINT"));
};

await main();
