import { ColibriRequestError } from "../client.js";
import { canImportHistory, type HistoryConnector, type RoomAccess } from "../connector.js";
import type { BackfillProgress } from "../store.js";
import type { AvatarSync } from "./avatars.js";
import type { BridgeCore } from "./core.js";
import { HistoryCap } from "./history-cap.js";
import { BackfillStopped, HistoryWalker } from "./history-walk.js";
import type { InboundThreads } from "./inbound-threads.js";
import type { MessagePreparer } from "./prepare.js";
import type { BackfillJob, Portal } from "./types.js";

type BackfillRetry = {
	failures: number;
	retryAt: number;
	timer: ReturnType<typeof setTimeout>;
};

const DEFAULT_BACKFILL_QUEUED_REPORT_INTERVAL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_CONCURRENT_BACKFILLS = 3;
const BACKFILL_RETRY_AFTER_MS = 15 * 60 * 1000;
const BACKFILL_RETRY_MAX_MS = 6 * 60 * 60 * 1000;

class BackfillDenied extends Error {
	readonly access: RoomAccess;

	constructor(access: RoomAccess) {
		super(`the bridge can't read the room: ${access}`);
		this.access = access;
	}
}

const deniedAccess = (connector: HistoryConnector, error: unknown): RoomAccess | undefined => {
	return error instanceof BackfillDenied ? error.access : connector.accessFailure?.(error);
};

const backfillFailureCode = (error: unknown, access: RoomAccess | undefined): string => {
	if (access) return access;
	if (error instanceof ColibriRequestError) return error.error;

	return "Unknown";
};

const withoutFailure = ({ failure: _failure, ...progress }: BackfillProgress) => {
	return progress;
};

export class Backfills {
	private readonly running = new Map<string, Promise<void>>();
	private readonly active = new Set<string>();
	private readonly waiting: { community: string; start: () => void }[] = [];
	private readonly retries = new Map<string, BackfillRetry>();
	private readonly walker: HistoryWalker;
	private readonly cap: HistoryCap;

	constructor(
		private readonly core: BridgeCore,
		avatars: AvatarSync,
		threads: InboundThreads,
		preparer: MessagePreparer,
	) {
		this.walker = new HistoryWalker(core, avatars, threads, preparer);
		this.cap = new HistoryCap(core);
	}

	get activeCount(): number {
		return this.running.size;
	}

	get waitingCount(): number {
		return this.waiting.length;
	}

	start(): void {
		const connector = this.core.options.connector;

		if (!canImportHistory(connector)) return;

		for (const portal of [...this.core.byChannel.values()].flat()) {
			const request = portal.backfill;

			if (!request) continue;

			const key = `${portal.key} ${request.requestedAt}`;

			if (this.running.has(key)) continue;

			const run = this.backfill(connector, portal, key).finally(() => this.running.delete(key));

			this.running.set(key, run);
		}
	}

	async stop(): Promise<void> {
		for (const retry of this.retries.values()) clearTimeout(retry.timer);

		this.startWaiting();
		await this.settled();
	}

	async settled(): Promise<void> {
		await Promise.all([...this.running.values()]);
	}

	private async backfill(connector: HistoryConnector, parent: Portal, key: string): Promise<void> {
		const stored = await this.core.store.backfill(key);

		if (stored && !this.resumable(key, stored)) return;

		const turn = this.turn(parent.community);
		const stopReporting = turn.waiting() ? this.reportQueued(parent, stored) : undefined;

		try {
			await turn.ready;
		} finally {
			stopReporting?.();
		}

		try {
			if (!this.core.stopped) await this.run(connector, parent, key);
		} finally {
			this.active.delete(parent.community);
			this.startWaiting();
		}
	}

	private turn(community: string): { ready: Promise<void>; waiting: () => boolean } {
		const entry = { community, start: () => {} };

		const ready = new Promise<void>((resolve) => {
			entry.start = resolve;
		});

		this.waiting.push(entry);
		this.startWaiting();

		return { ready, waiting: () => this.waiting.includes(entry) };
	}

	private reportQueued(parent: Portal, stored: BackfillProgress | null): () => void {
		const core = this.core;
		const request = parent.backfill;

		if (!request) return () => {};

		const interval =
			core.options.backfillQueuedReportIntervalMs ?? DEFAULT_BACKFILL_QUEUED_REPORT_INTERVAL_MS;

		const send = () => {
			void core.options.client
				.reportBackfill({
					...core.ref(parent),
					channel: parent.channel,
					requestedAt: request.requestedAt,
					state: "queued",
					imported: stored?.imported ?? 0,
					from: stored?.from ?? request.since ?? request.requestedAt,
					until: stored?.until ?? request.requestedAt,
					...(stored?.reached ? { reached: stored.reached } : {}),
					...(stored?.limit ? { limit: stored.limit } : {}),
				})
				.catch((error) => core.log.debug({ error: String(error) }, "bridge.backfill.reportFailed"));
		};

		send();

		const timer = setInterval(send, interval);

		timer.unref?.();

		return () => clearInterval(timer);
	}

	private startWaiting(): void {
		const cap = this.core.options.maxConcurrentBackfills ?? DEFAULT_MAX_CONCURRENT_BACKFILLS;

		for (const entry of [...this.waiting]) {
			if (!this.core.stopped) {
				if (this.active.size >= cap) return;
				if (this.active.has(entry.community)) continue;
			}

			this.active.add(entry.community);
			this.waiting.splice(this.waiting.indexOf(entry), 1);
			entry.start();
		}
	}

	private resumable(key: string, stored: BackfillProgress): boolean {
		if (stored.state === "running") return true;
		if (stored.state !== "failed") return false;

		const retry = this.retries.get(key);

		return retry === undefined || Date.now() >= retry.retryAt;
	}

	private scheduleRetry(key: string): void {
		const previous = this.retries.get(key);

		if (previous) clearTimeout(previous.timer);

		const failures = (previous?.failures ?? 0) + 1;
		const delay = Math.min(BACKFILL_RETRY_AFTER_MS * 2 ** (failures - 1), BACKFILL_RETRY_MAX_MS);

		const timer = setTimeout(() => {
			const retry = this.retries.get(key);

			if (retry) retry.retryAt = 0;
			if (!this.core.stopped) this.start();
		}, delay);

		timer.unref?.();
		this.retries.set(key, { failures, retryAt: Date.now() + delay, timer });
	}

	private clearRetry(key: string): void {
		const retry = this.retries.get(key);

		if (retry) clearTimeout(retry.timer);

		this.retries.delete(key);
	}

	private async run(connector: HistoryConnector, parent: Portal, key: string): Promise<void> {
		const core = this.core;
		const request = parent.backfill;

		if (!request) return;

		const store = core.store;
		const stored = await store.backfill(key);

		if (stored && !this.resumable(key, stored)) return;

		const started = !!stored && stored.from !== stored.until;
		const since = started ? stored.from : request.since;

		const job: BackfillJob = {
			connector,
			parent,
			key,
			...(since ? { since } : {}),
			until: request.requestedAt,
			progress: stored
				? { ...withoutFailure(stored), state: "running" }
				: {
						state: "running",
						from: request.requestedAt,
						until: request.requestedAt,
						threadsDone: [],
						imported: 0,
					},
			reportedAt: 0,
		};

		try {
			const denied = await connector.historyAccess?.(core.location(parent));

			if (denied) throw new BackfillDenied(denied);

			if (!started) {
				const capped = await this.cap.since(connector, parent);

				if (capped) {
					job.since = capped.since;
					job.progress.from = capped.since;
					job.progress.limit = capped.limit;
				} else {
					job.progress.limit = undefined;

					job.progress.from =
						request.since ??
						(await core.retrying(() => connector.roomCreatedAt(core.location(parent))));
				}

				await store.putBackfill(key, job.progress);
			}

			await this.walker.report(job, true);
			await this.walker.room(job);
			job.progress.state = "done";
			this.clearRetry(key);
		} catch (error) {
			if (error instanceof BackfillStopped || core.stopped) return;

			job.progress.state = "failed";

			const access = deniedAccess(connector, error);

			if (access) job.progress.failure = access;

			this.scheduleRetry(key);

			core.metrics.count("backfillFailures", {
				code: backfillFailureCode(error, access),
			});

			core.log.warn(
				{
					channel: parent.channel,
					registration: parent.registration,
					error: error instanceof Error ? error.message : String(error),
					...(error instanceof ColibriRequestError ? { code: error.error } : {}),
				},
				"bridge.backfill.failed",
			);
		}

		await store.putBackfill(key, job.progress);
		await this.walker.report(job, true);
	}
}
