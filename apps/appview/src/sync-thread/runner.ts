import type { AuthzChange } from "@colibri-social/projections";
import type { Config } from "../config.js";
import type { BaseContext } from "../context-base.js";
import { createHeldHints } from "../held-hints.js";
import { localSyncControl, type SyncControl } from "../sync-control.js";
import { type SyncThread, startSyncThread } from "./thread.js";

export type SyncRunner = {
	start(): void;
	stop(): Promise<void>;
	kill(): void;
	authzChanged(change: AuthzChange): void;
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

export const inProcessRunner = (ctx: Pick<BaseContext, "syncEngine" | "log">): SyncRunner => {
	return {
		start: () => {
			void ctx.syncEngine
				.start()
				.catch((error: unknown) => ctx.log.warn({ err: error }, "sync.startFailed"));
		},
		stop: async () => ctx.syncEngine.pause(),
		kill: () => {},
		authzChanged: () => {},
	};
};

export const threadRunner = ({
	ctx,
	config,
	onDied,
	startThread = startSyncThread,
}: ThreadRunnerOptions): SyncRunner => {
	const held = createHeldHints();
	let thread: SyncThread | null = null;

	const withoutThread: SyncControl = {
		...localSyncControl(ctx.syncEngine, ctx.log),
		notifyWrite: (space, author, hint = {}) => held.hold(space, author, hint),
		notifyHostWrite: async (space, author, hint) => held.hold(space, author, hint),
	};

	const detach = (): SyncThread | null => {
		const current = thread;

		thread = null;
		ctx.routeSync(withoutThread);

		return current;
	};

	ctx.credentialPeers.changed = (community) => thread?.credentialsChanged(community);

	return {
		start: () => {
			ctx.syncEngine.pause();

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
				onDied: (error) => {
					detach();
					onDied(error);
				},
			});

			ctx.routeSync(thread.control);

			for (const { space, author, hint } of ctx.syncEngine.pendingWrites()) {
				thread.control.notifyWrite(space, author, hint);
			}

			held.applyTo(thread.control);
		},
		stop: async () => {
			await detach()?.stop();
			held.applyTo({ notifyWrite: ctx.announce.syncHint });
		},
		kill: () => {
			void detach()?.kill();
		},
		authzChanged: (change) => thread?.authzChanged(change),
	};
};
