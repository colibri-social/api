import { SecretBox } from "@colibri-social/community";
import { busAnnouncer, type EventMessage } from "../announce.js";
import { postgresBusSender } from "../bus-sender.js";
import type { Config } from "../config.js";
import { createBaseContext } from "../context-base.js";
import { catchUpIdleSpaces } from "../idle-catch-up.js";
import { claimClockId } from "../locks.js";
import { createLogger } from "../logger.js";
import { connectPipeline } from "../pipeline.js";
import { observeDatabasePools } from "../runtime-gauges.js";
import { installFatalHandlers, startErrorReporting, stopErrorReporting } from "../sentry.js";
import { handOverPendingWrites } from "../sync-handover.js";
import { resolveVersion } from "../version.js";
import { type MainThreadCalls, primaryConfirmedOver, type SyncThreadCalls } from "./calls.js";
import { syncControlHandlers } from "./control.js";
import { createThreadLink, type LinkPort } from "./link.js";
import { reportMetrics } from "./metrics.js";

export type SyncRuntimeOptions = {
	config: Config;
	nodeId: string;
};

const SETTLE_MS = 3_000;

const settled = async (work: Promise<unknown>): Promise<void> => {
	let timer: NodeJS.Timeout | undefined;

	const expired = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, SETTLE_MS);
	});

	await Promise.race([work, expired]);
	clearTimeout(timer);
};

export const startSyncRuntime = async (
	{ config, nodeId }: SyncRuntimeOptions,
	port: LinkPort,
): Promise<void> => {
	const log = createLogger(config).child({ thread: "sync" });

	installFatalHandlers(log);
	startErrorReporting(config, `appview@${resolveVersion()}`, { thread: "sync" });

	const secrets = await SecretBox.fromBase64(config.CREDENTIAL_ENCRYPTION_KEY);
	const ctx = await createBaseContext(config, secrets, log);

	const sender = postgresBusSender<EventMessage>({
		url: config.DATABASE_URL,
		nodeId: `${nodeId}:sync`,
		database: ctx.database,
		log,
		kindOf: (message) => message.t,
	});

	const clockLock = await claimClockId(ctx.database);

	if (!clockLock) log.warn("notifications.clockIdUnclaimed");

	ctx.announce = busAnnouncer(sender);
	ctx.rateLimitReporter.attach(ctx.announce);

	ctx.authzChanges.route((change) => {
		ctx.authzChanges.deliver(change);
		sender.publish({ t: "authz", change });
	});

	const disconnectPipeline = connectPipeline({ ctx });

	const running = new AbortController();

	const stop = async (): Promise<void> => {
		running.abort();
		ctx.syncEngine.pause();
		handOverPendingWrites(ctx);

		await settled(ctx.syncEngine.drain());
		await settled(disconnectPipeline());
		await sender.close();
		await clockLock?.release();
		await ctx.syncEngine.stop();
		ctx.blocklist?.stop();
		await ctx.database.close();
		await metrics.stop();
		await stopErrorReporting();
	};

	const calls: SyncThreadCalls = {
		...syncControlHandlers(ctx.sync),
		authzChanged: (change) => ctx.authzChanges.deliver(change),
		blocklistChanged: () => void ctx.blocklist?.reload(),
		credentialsChanged: async (community) => {
			ctx.credentials.dropSession(community);
			await ctx.hosts.refresh(community);
		},
		ping: () => {},
		stop,
	};

	const link = createThreadLink<MainThreadCalls>(port, calls, log);

	ctx.primaryGate.confirmed = primaryConfirmedOver(link);
	ctx.credentialPeers.changed = (community) => link.send("credentialsChanged", community);
	ctx.syncEngine.on("spaceDeleted", (space) => link.send("spaceDeleted", space));

	const metrics = reportMetrics((report) => link.send("metrics", report));

	observeDatabasePools(ctx.database);

	await ctx.syncEngine.start();
	await metrics.flush();
	link.send("ready");

	void catchUpIdleSpaces({
		engine: ctx.syncEngine,
		store: ctx.syncStore,
		log,
		signal: running.signal,
	}).catch((error: unknown) => log.warn({ err: error }, "sync.idleCheckFailed"));
};
