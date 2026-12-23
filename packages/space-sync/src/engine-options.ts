import type { KemKeyResolver, SpaceClient, SpaceCredentials } from "@colibri-social/space";
import type { RepoSync } from "./repo-sync.js";
import type { RepoHostResolver, SyncLog, SyncStore, SyncTrigger } from "./types.js";
import type { Verifier } from "./verify-pool.js";

export const DEFAULT_SWEEP_INTERVAL_MS = 300_000;

export type NotifyWriteHint = {
	rev?: string;
	spaceRev?: string;
	prevSpaceRev?: string;
	setHashBase64?: string;
	trigger?: SyncTrigger;
	notifiedAt?: number;
};

export type PendingWrite = {
	space: string;
	author: string;
	hint: NotifyWriteHint;
};

export type SpaceRevHint = {
	spaceRev?: string;
	prevSpaceRev?: string;
};

export type IdlePolicy = {
	idleAfterMs: number;
	idleSweepIntervalMs: number;
};

export type SyncEngineOptions = {
	client: SpaceClient;
	credentials: SpaceCredentials;
	store: SyncStore;
	hosts: RepoHostResolver;
	keys: KemKeyResolver;
	concurrency?: number;
	sweepIntervalMs?: number;
	maxBackoffMs?: number;
	pageLimit?: number;
	maxRepoBytes?: number;
	registrationRenewMarginMs?: number;
	isBlocked?: (did: string) => Promise<boolean>;
	canRenew?: (space: string) => Promise<boolean>;
	idle?: IdlePolicy;
	maxChaseAttempts?: number;
	chaseDelaysMs?: readonly number[];
	workerThreads?: number;
	verifier?: Verifier;
	repos?: Pick<RepoSync, "sync">;
	now?: () => Date;
	log?: SyncLog;
};

export type EngineLog = (
	event: string,
	detail: Record<string, unknown>,
	level?: "debug" | "warn",
) => void;
