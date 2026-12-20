import type { ImportedMessageInput } from "../client.js";
import type { HistoryMessage, HistoryThread } from "../connector.js";
import type { AvatarSync } from "./avatars.js";
import type { BridgeCore } from "./core.js";
import type { InboundThreads } from "./inbound-threads.js";
import type { MessagePreparer } from "./prepare.js";
import type { BackfillJob, Portal } from "./types.js";

type WalkSteps = {
	cursor: () => string | undefined;
	advance: (last: HistoryMessage) => void;
	before?: (message: HistoryMessage, flush: () => Promise<void>) => Promise<void>;
};

const DEFAULT_BACKFILL_BATCH_SIZE = 25;
const DEFAULT_BACKFILL_REPORT_INTERVAL_MS = 5000;

export class BackfillStopped extends Error {}

export class HistoryWalker {
	constructor(
		private readonly core: BridgeCore,
		private readonly avatars: AvatarSync,
		private readonly threads: InboundThreads,
		private readonly preparer: MessagePreparer,
	) {}

	async room(job: BackfillJob): Promise<void> {
		const { connector, parent, progress } = job;
		const core = this.core;

		const threads = (
			await core.retrying(() =>
				connector.listThreads({
					...core.location(parent),
					...(job.since ? { since: job.since } : {}),
					until: job.until,
				}),
			)
		)
			.filter(
				(thread) => thread.createdAt <= job.until && !progress.threadsDone.includes(thread.id),
			)
			.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

		await this.walk(job, parent, {
			cursor: () => progress.cursor,
			advance: (last) => {
				progress.cursor = last.id;
				progress.reached = last.createdAt;
			},
			before: async (message, flush) => {
				while (threads[0] && threads[0].createdAt <= message.createdAt) {
					await flush();

					const thread = threads.shift();

					if (thread) await this.thread(job, thread);
				}
			},
		});

		for (const thread of threads) await this.thread(job, thread);
	}

	private async thread(job: BackfillJob, thread: HistoryThread): Promise<void> {
		const { parent, progress } = job;
		const core = this.core;

		if (progress.thread?.id !== thread.id) progress.thread = { id: thread.id };

		const portal = await core.onQueue(parent.key, () =>
			core.retrying(() => this.threads.ensure(parent, thread, thread.author, thread.createdAt)),
		);

		if (portal) {
			await this.walk(job, portal, {
				cursor: () => progress.thread?.cursor,
				advance: (last) => {
					progress.thread = { id: thread.id, cursor: last.id };
				},
			});
		}

		progress.threadsDone.push(thread.id);
		delete progress.thread;
		await core.store.putBackfill(job.key, progress);
	}

	private async walk(job: BackfillJob, portal: Portal, steps: WalkSteps): Promise<void> {
		const core = this.core;
		const size = core.options.backfillBatchSize ?? DEFAULT_BACKFILL_BATCH_SIZE;
		let batch: HistoryMessage[] = [];

		const flush = async () => {
			const held = batch;

			batch = [];
			await this.importBatch(job, portal, held, steps.advance);
		};

		for (;;) {
			const after = steps.cursor();

			const page = await core.retrying(() =>
				job.connector.fetchHistory({
					...core.location(portal),
					...(job.since && !portal.remoteThread ? { since: job.since } : {}),
					until: job.until,
					...(after ? { after } : {}),
				}),
			);

			const due = page.filter((message) => message.createdAt <= job.until);

			if (due.length === 0) return;

			for (const message of due) {
				if (core.stopped) throw new BackfillStopped();

				await steps.before?.(message, flush);

				const needsEarlier = batch.some(
					(held) => held.id === message.replyTo || held.id === message.forward?.remoteMessage,
				);

				if (batch.length >= size || needsEarlier) await flush();

				batch.push(message);
			}

			await flush();

			if (due.length < page.length) return;
		}
	}

	private async importBatch(
		job: BackfillJob,
		portal: Portal,
		batch: HistoryMessage[],
		advance: (last: HistoryMessage) => void,
	): Promise<void> {
		const core = this.core;
		const last = batch.at(-1);

		if (!last) return;
		if (core.stopped || !this.requested(job)) throw new BackfillStopped();

		await core.onQueue(portal.key, async () => {
			const registration = core.mappingRegistration(portal);
			const messages: ImportedMessageInput[] = [];

			for (const message of batch) {
				const known = await core.store.byRemote({
					registration,
					kind: "message",
					remoteId: message.id,
				});

				if (known) continue;

				const prepared = await core.retrying(() => this.preparer.prepare(portal, message));

				if (prepared) {
					messages.push({ ...prepared, remoteMessage: message.id, createdAt: message.createdAt });
				}
			}

			if (messages.length > 0) {
				const results = await core.retrying(() =>
					core.options.client.importMessages({
						...core.ref(portal),
						channel: portal.channel,
						messages,
					}),
				);

				const authors = new Map(messages.map((message) => [message.remoteMessage, message.author]));

				for (const result of results) {
					const author = authors.get(result.remoteMessage);

					if (result.avatarDropped && author) await this.avatars.forgetAvatar(portal, author.id);

					await this.preparer.mapMessage(portal, result.remoteMessage, result.rkey);
				}

				job.progress.imported += results.length;
				core.metrics.count("backfillMessages", {}, results.length);
			}

			advance(last);
			await core.store.putBackfill(job.key, job.progress);
		});

		await this.report(job, false);
	}

	async report(job: BackfillJob, force: boolean): Promise<void> {
		const core = this.core;
		const now = Date.now();
		const interval = core.options.backfillReportIntervalMs ?? DEFAULT_BACKFILL_REPORT_INTERVAL_MS;

		if (!force && now - job.reportedAt < interval) return;

		job.reportedAt = now;

		const { progress, parent } = job;

		await core.options.client
			.reportBackfill({
				...core.ref(parent),
				channel: parent.channel,
				requestedAt: job.until,
				state: progress.state,
				imported: progress.imported,
				from: progress.from,
				until: progress.until,
				...(progress.reached ? { reached: progress.reached } : {}),
				...(progress.failure ? { failure: progress.failure } : {}),
				...(progress.limit ? { limit: progress.limit } : {}),
			})
			.catch((error) => core.log.debug({ error: String(error) }, "bridge.backfill.reportFailed"));
	}

	private requested(job: BackfillJob): boolean {
		return (this.core.byChannel.get(job.parent.channel) ?? []).some(
			(portal) => portal.key === job.parent.key && portal.backfill?.requestedAt === job.until,
		);
	}
}
