import type { IdentityResolver } from "@colibri-social/identity";
import type { Logger } from "../logger.js";
import { count, observe } from "../metrics.js";
import { type HostIndex, hostKey, setHostIndex } from "./host-index.js";
import type { BlockedHostStore } from "./store.js";

export type BlockedPath =
	| "auth"
	| "sync"
	| "profile"
	| "activity"
	| "emoji"
	| "federation"
	| "blob"
	| "notification"
	| "community"
	| "socket";

export type Blocklist = {
	readonly source: string | undefined;
	readonly size: number;
	isProtected: (host: string) => boolean;
	isHostBlocked: (url: string) => Promise<boolean>;
	isActorBlocked: (did: string, path: BlockedPath) => Promise<boolean>;
	reload: () => Promise<void>;
	subscribe: (listener: () => void) => () => void;
	stop: () => void;
};

export type BlocklistOptions = {
	source: string | undefined;
	ownHosts: readonly (string | undefined)[];
	store: Pick<BlockedHostStore, "active">;
	identity: Pick<IdentityResolver, "resolveDid">;
	log: Pick<Logger, "warn">;
	createIndex?: (hosts: Iterable<string>) => HostIndex;
	reloadMs?: number;
};

export const BLOCKLIST_RELOAD_MS = 60_000;

export const createBlocklist = ({
	source,
	ownHosts,
	store,
	identity,
	log,
	createIndex = setHostIndex,
	reloadMs = BLOCKLIST_RELOAD_MS,
}: BlocklistOptions): Blocklist => {
	const listeners = new Set<() => void>();
	const protectedHosts = new Set(ownHosts.map((url) => (url ? hostKey(url) : null)));
	let index = createIndex([]);
	let fingerprint = "";
	let reloading: Promise<void> = Promise.resolve();

	const isProtected = (host: string): boolean => {
		return protectedHosts.has(host);
	};

	const load = async (): Promise<void> => {
		if (!source) return;

		const hosts = (await store.active(source, new Date())).filter((host) => !isProtected(host));
		const next = hosts.sort().join(" ");

		if (next === fingerprint) return;

		index = createIndex(hosts);
		fingerprint = next;

		for (const listener of [...listeners]) listener();
	};

	const reload = (): Promise<void> => {
		reloading = reloading.then(load).catch((error: unknown) => {
			log.warn({ err: error }, "blocklist.reloadFailed");
		});

		return reloading;
	};

	const isHostBlocked = async (url: string): Promise<boolean> => {
		const host = hostKey(url);

		if (!host || isProtected(host) || !index.mightContain(host)) return false;

		return index.confirm(host);
	};

	const timer = source ? setInterval(() => void reload(), reloadMs) : undefined;

	timer?.unref();

	const stopGauge = observe("blockedHosts", () => [{ value: index.size }]);

	return {
		source,
		get size() {
			return index.size;
		},
		isProtected,
		isHostBlocked,
		isActorBlocked: async (did, path) => {
			if (index.size === 0) return false;

			const pds = (await identity.resolveDid(did).catch(() => null))?.pds;

			if (!pds || !(await isHostBlocked(pds))) return false;

			count("blockedHostRejections", { path });

			return true;
		},
		reload,
		subscribe: (listener) => {
			listeners.add(listener);

			return () => {
				listeners.delete(listener);
			};
		},
		stop: () => {
			clearInterval(timer);
			stopGauge();
			listeners.clear();
		},
	};
};

export const actorBlocked = async (
	ctx: { blocklist?: Blocklist | undefined },
	did: string,
	path: BlockedPath,
): Promise<boolean> => {
	return (await ctx.blocklist?.isActorBlocked(did, path)) ?? false;
};
