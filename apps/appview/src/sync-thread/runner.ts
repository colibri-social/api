import type { AuthzChange } from "@colibri-social/projections";
import type { Config } from "../config.js";
import type { BaseContext } from "../context-base.js";
import { createHeldHints } from "../held-hints.js";
import { catchUpIdleSpaces } from "../idle-catch-up.js";
import { createOpenRenewals, type OpenRenewals } from "../open-renewals.js";
import { reportFailure } from "../sentry.js";
import { localSyncControl, type SyncControl } from "../sync-control.js";
import { type SyncThread, startSyncThread } from "./thread.js";

export type SyncRunner = {
	start(): void;
	stop(): Promise<void>;
	kill(): void;
	authzChanged(change: AuthzChange): void;
	blocklistChanged(): void;
};

type RunnerContext = Pick<
	BaseContext,
	| "nodeId"
	| "log"
	| "announce"
	| "syncEngine"
	| "routeSync"
	| "primaryGate"
	| "credentials"
	| "credentialPeers"
	| "hosts"
	| "notifyTokens"
>;

export type ThreadRunnerOptions = {
	ctx: RunnerContext;
	config: Config;
	onDied: (error: Error) => void;
	startThread?: typeof startSyncThread;
};

const RESTART_DELAY_MS = 1_000;
const MAX_CRASHES = 3;
const CRASH_WINDOW_MS = 10 * 60_000;
const RECENT_WRITES_MS = 2 * 60_000;

const trackingRenewals = (control: SyncControl, renewals: OpenRenewals): SyncControl => {
	return {
		...control,
		renewLapsedRegistration: (space, spaceRev) => {
			const work = control.renewLapsedRegistration(space, spaceRev);

			return renewals.track(space, spaceRev, work);
		},
	};
};

export const inProcessRunner = (
	ctx: Pick<BaseContext, "syncEngine" | "syncStore" | "log" | "announce" | "routeSync">,
): SyncRunner => {
	const { syncEngine: engine, syncStore: store, log } = ctx;
	const renewals = createOpenRenewals();
	let running = new AbortController();

	const run = async (signal: AbortSignal): Promise<void> => {
		await engine.start();
		await catchUpIdleSpaces({ engine, store, log, signal });
	};

	return {
		start: () => {
			running = new AbortController();
			ctx.routeSync(trackingRenewals(localSyncControl(engine, log), renewals));

			void run(running.signal).catch((error: unknown) =>
				log.warn({ err: error }, "sync.startFailed"),
			);
		},
		stop: async () => {
			running.abort();
			engine.pause();
			renewals.applyTo(ctx.announce.renewalHint);
		},
		kill: () => {},
		authzChanged: () => {},
		blocklistChanged: () => {},
	};
};

export const threadRunner = ({
	ctx,
	config,
	onDied,
	startThread = startSyncThread,
}: ThreadRunnerOptions): SyncRunner => {
	const held = createHeldHints();
	const renewals = createOpenRenewals();
	let recent = createHeldHints(Date.now, RECENT_WRITES_MS);
	let thread: SyncThread | null = null;
	let restart: NodeJS.Timeout | undefined;
	let crashes: number[] = [];

	const withoutThread: SyncControl = {
		...localSyncControl(ctx.syncEngine, ctx.log),
		notifyWrite: (space, author, hint = {}) => held.hold(space, author, hint),
		notifyHostWrite: async (space, author, hint) => held.hold(space, author, hint),
		renewLapsedRegistration: async (space, spaceRev) => renewals.hold(space, spaceRev),
	};

	const remembering = (control: SyncControl): SyncControl => {
		return {
			...trackingRenewals(control, renewals),
			notifyWrite: (space, author, hint = {}) => {
				recent.hold(space, author, hint);
				control.notifyWrite(space, author, hint);
			},
			notifyHostWrite: (space, author, hint) => {
				recent.hold(space, author, hint);

				return control.notifyHostWrite(space, author, hint);
			},
		};
	};

	const detach = (): SyncThread | null => {
		const current = thread;

		thread = null;
		clearTimeout(restart);
		ctx.routeSync(withoutThread);

		return current;
	};

	const launch = (): SyncControl => {
		thread = startThread({
			config,
			nodeId: ctx.nodeId,
			log: ctx.log,
			calls: {
				primaryConfirmed: () => ctx.primaryGate.confirmed(),
				credentialsChanged: async (community) => {
					ctx.credentials.dropSession(community);
					await ctx.hosts.refresh(community);
				},
				spaceDeleted: (space) => ctx.notifyTokens.forget(space),
			},
			onDied: crashed,
		});

		const control = remembering(thread.control);

		ctx.routeSync(control);
		recent.applyTo(thread.control);
		held.applyTo(control);
		renewals.applyTo(control.renewLapsedRegistration);

		return control;
	};

	const crashed = (error: Error): void => {
		const now = Date.now();

		detach();
		reportFailure(error, { stage: "syncThread" });
		crashes = [...crashes.filter((at) => now - at < CRASH_WINDOW_MS), now];

		if (crashes.length >= MAX_CRASHES) {
			onDied(error);

			return;
		}

		ctx.log.error({ err: error, crashes: crashes.length }, "syncThread.restarting");
		restart = setTimeout(launch, RESTART_DELAY_MS);
	};

	ctx.credentialPeers.changed = (community) => thread?.credentialsChanged(community);

	return {
		start: () => {
			ctx.syncEngine.pause();

			const control = launch();

			for (const { space, author, hint } of ctx.syncEngine.pendingWrites()) {
				control.notifyWrite(space, author, hint);
			}
		},
		stop: async () => {
			const current = detach();

			if (current) {
				await current.stop();
				recent = createHeldHints(Date.now, RECENT_WRITES_MS);
			}

			recent.applyTo({ notifyWrite: ctx.announce.syncHint });
			held.applyTo({ notifyWrite: ctx.announce.syncHint });
			renewals.applyTo(ctx.announce.renewalHint);
		},
		kill: () => {
			void detach()?.kill();
		},
		authzChanged: (change) => thread?.authzChanged(change),
		blocklistChanged: () => thread?.blocklistChanged(),
	};
};
