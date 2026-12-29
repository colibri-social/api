import { ColibriRequestError, isRetryable, type MessageView, type ThreadView } from "../client.js";
import { canEdit, canReact, canRelay, canThread } from "../connector.js";
import type { Mapping } from "../store.js";
import type { BridgeCore } from "./core.js";
import { colibriRecordKey, parseColibriRecordKey } from "./keys.js";
import type { Outbound } from "./outbound.js";
import { catchUpReactions } from "./reaction-catch-up.js";
import { tidMillis } from "./tid.js";
import type { Portal } from "./types.js";

type Run = {
	connection: number;
	since: number;
	sent: Map<string, Promise<Mapping[]>>;
	missing: Array<{ portal: Portal; mapping: Mapping }>;
};

type RecentMessages = { messages: MessageView[]; partial: boolean };

const OVERLAP_MS = 60 * 1000;
const MAX_WINDOW_MS = 24 * 60 * 60 * 1000;
const SUBSCRIBE_WAIT_MS = 10 * 1000;
const DELETION_RECHECK_MS = 60 * 1000;
const PAGE_SIZE = 100;
const MAX_CONCURRENT = 3;

const messageTime = (message: MessageView): number => {
	return tidMillis(message.placement ?? message.rkey) ?? Date.parse(message.createdAt);
};

const recordKeyOf = (portal: Portal, message: MessageView): string => {
	return colibriRecordKey({
		channel: portal.channel,
		did: message.author.did,
		rkey: message.rkey,
	});
};

export class CatchUp {
	private readonly running = new Set<Promise<void>>();
	private readonly waiting: Array<() => void> = [];
	private slots = MAX_CONCURRENT;
	private connection = 0;
	private covered = false;
	private heardAt = 0;
	private confirm: () => void = () => {};

	constructor(
		private readonly core: BridgeCore,
		private readonly outbound: Outbound,
	) {}

	opened(refreshed: Promise<void>): void {
		const connection = ++this.connection;

		const confirmed = new Promise<void>((resolve) => {
			this.confirm = resolve;
		});

		this.covered = false;
		this.heardAt = Date.now();

		const run = this.run(connection, refreshed, confirmed)
			.catch((error) => {
				this.core.log.warn({ error: String(error) }, "bridge.catchUp.failed");
			})
			.finally(() => this.running.delete(run));

		this.running.add(run);
	}

	heard(kind: string): void {
		this.heardAt = Date.now();

		if (kind === "subscribed") this.confirm();
		if (kind === "ack") void this.stamp();
	}

	async closed(): Promise<void> {
		this.connection++;
		this.confirm();

		const stamped = this.stamp();

		this.covered = false;
		await stamped;
	}

	async settled(): Promise<void> {
		await Promise.all(this.running);
	}

	private async stamp(): Promise<void> {
		if (!this.covered) return;

		await this.core.store.putConnectedAt(this.heardAt).catch((error) => {
			this.core.log.warn({ error: String(error) }, "bridge.catchUp.stampFailed");
		});
	}

	private active(connection: number): boolean {
		return !this.core.stopped && this.connection === connection;
	}

	private async run(
		connection: number,
		refreshed: Promise<void>,
		confirmed: Promise<void>,
	): Promise<void> {
		const core = this.core;
		const connectedAt = await core.store.connectedAt();

		if (connectedAt !== null && canRelay(core.options.connector)) {
			await refreshed;
			await Promise.race([confirmed, core.pause(SUBSCRIBE_WAIT_MS)]);

			const complete = await this.relayMissed({
				connection,
				since: Math.max(connectedAt - OVERLAP_MS, Date.now() - MAX_WINDOW_MS),
				sent: new Map(),
				missing: [],
			});

			if (!complete) {
				core.log.warn({ since: new Date(connectedAt).toISOString() }, "bridge.catchUp.incomplete");

				return;
			}
		}

		if (!this.active(connection)) return;

		this.covered = true;
		await this.stamp();
	}

	private async relayMissed(run: Run): Promise<boolean> {
		const portals = [...this.core.byChannel.values()].flat();

		const results = await Promise.all(
			portals.map((portal) => this.inTurn(run, portal, () => this.portal(run, portal))),
		);

		if (results.includes(false)) return false;
		if (run.missing.length === 0) return this.active(run.connection);

		await this.core.pause(DELETION_RECHECK_MS);

		const rechecks = Map.groupBy(run.missing, ({ portal }) => `${portal.key} ${portal.channel}`);

		const deleted = await Promise.all(
			[...rechecks.values()].map((entries) => {
				const portal = entries[0]?.portal;

				return portal
					? this.inTurn(run, portal, () =>
							this.deleteMissing(
								run,
								portal,
								entries.map((entry) => entry.mapping),
							),
						)
					: true;
			}),
		);

		return !deleted.includes(false) && this.active(run.connection);
	}

	private async inTurn(run: Run, portal: Portal, work: () => Promise<void>): Promise<boolean> {
		return this.core.onQueue(portal.key, async () => {
			await this.takeSlot();

			try {
				if (!this.active(run.connection)) return false;

				await work();

				return this.active(run.connection);
			} catch (error) {
				this.core.log.warn(
					{
						channel: portal.channel,
						registration: portal.registration,
						error: error instanceof Error ? error.message : String(error),
						...(error instanceof ColibriRequestError ? { code: error.error } : {}),
					},
					"bridge.catchUp.channelFailed",
				);

				return !isRetryable(error);
			} finally {
				this.releaseSlot();
			}
		});
	}

	private async takeSlot(): Promise<void> {
		if (this.slots > 0) {
			this.slots--;

			return;
		}

		await new Promise<void>((resolve) => this.waiting.push(resolve));
	}

	private releaseSlot(): void {
		const next = this.waiting.shift();

		if (next) next();
		else this.slots++;
	}

	private async portal(run: Run, parent: Portal): Promise<void> {
		const core = this.core;

		await this.messages(run, parent);

		const spaces = new Set<string>();

		for (const thread of await this.recentThreads(run, parent)) {
			if (!this.active(run.connection)) return;

			spaces.add(thread.space);

			if (this.threadPortal(parent, thread.space)) continue;
			if (Date.parse(thread.createdAt) < run.since) continue;

			core.metrics.count("caughtUp", { kind: "thread" });

			await core.guard(parent, "colibri.thread.create", () => this.outbound.thread(parent, thread));
		}

		for (const mapping of await this.sentSince(run, parent)) spaces.add(mapping.channel);

		for (const space of spaces) {
			const portal = this.threadPortal(parent, space);

			if (portal) await this.messages(run, portal);
		}
	}

	private threadPortal(parent: Portal, space: string): Portal | undefined {
		return this.core.threads.get(space)?.find((portal) => portal.key === parent.key);
	}

	private async recentThreads(run: Run, parent: Portal): Promise<ThreadView[]> {
		const core = this.core;
		const recent: ThreadView[] = [];
		let cursor: string | undefined;

		if (!canThread(core.options.connector)) return recent;

		do {
			const page = await core.retrying(() =>
				core.options.client.listThreads({
					community: parent.community,
					channel: parent.channel,
					limit: PAGE_SIZE,
					...(cursor ? { cursor } : {}),
				}),
			);

			const active = page.threads.filter(
				(thread) => Date.parse(thread.lastActivityAt) >= run.since,
			);

			recent.push(...active);
			cursor = active.length === page.threads.length ? page.cursor : undefined;
		} while (cursor && this.active(run.connection));

		return recent.reverse();
	}

	private async recentMessages(run: Run, channel: string): Promise<RecentMessages> {
		const core = this.core;
		const recent: MessageView[] = [];
		let partial = false;
		let cursor: string | undefined;

		do {
			const page = await core.retrying(() =>
				core.options.client.listMessages(channel, {
					limit: PAGE_SIZE,
					...(cursor ? { cursor } : {}),
				}),
			);

			const due = page.messages.filter((message) => messageTime(message) >= run.since);

			recent.push(...due);
			partial ||= (page.unavailableAuthors?.length ?? 0) > 0;
			cursor = due.length === page.messages.length ? page.cursor : undefined;
		} while (cursor && this.active(run.connection));

		return {
			messages: recent.reverse(),
			partial: partial || cursor !== undefined,
		};
	}

	private async messages(run: Run, portal: Portal): Promise<void> {
		const sent = await this.sentSince(run, portal);
		const { messages, partial } = await this.recentMessages(run, portal.channel);

		for (const message of messages) {
			if (!this.active(run.connection)) return;

			await this.message(run, portal, message, partial);
		}

		if (partial) return;

		const listed = new Set(messages.map((message) => recordKeyOf(portal, message)));

		for (const mapping of sent) {
			if (mapping.channel !== portal.channel || listed.has(mapping.rkey)) continue;

			run.missing.push({ portal, mapping });
		}
	}

	private async message(
		run: Run,
		portal: Portal,
		message: MessageView,
		partial: boolean,
	): Promise<void> {
		const core = this.core;

		if (message.legacy) return;

		const existing = await core.store.byColibri({
			registration: core.mappingRegistration(portal),
			kind: "message",
			rkey: recordKeyOf(portal, message),
		});

		if (!existing) {
			const ownEcho = this.outbound.isOwnEcho(portal, {
				did: message.author.did,
				bridgeRegistration: message.author.bridge?.registration,
			});

			if (ownEcho || messageTime(message) < this.registeredAt(portal)) return;

			core.metrics.count("caughtUp", { kind: "message" });

			await core.guard(portal, "colibri.message.create", () =>
				this.outbound.message(portal, message),
			);
		} else if (
			existing.origin === "colibri" &&
			message.updatedAt &&
			Date.parse(message.updatedAt) >= run.since &&
			canEdit(core.options.connector)
		) {
			core.metrics.count("caughtUp", { kind: "edit" });

			await core.guard(portal, "colibri.message.update", () =>
				this.outbound.message(portal, message, "update"),
			);
		}

		if (canReact(core.options.connector)) {
			await catchUpReactions(core, this.outbound, { portal, message, partial });
		}
	}

	private registeredAt(portal: Portal): number {
		const registration = this.core.registrations.find(
			(entry) => entry.community === portal.community && entry.id === portal.registration,
		);

		return registration ? Date.parse(registration.createdAt) : 0;
	}

	private async sentSince(run: Run, portal: Portal): Promise<Mapping[]> {
		const registration = this.core.mappingRegistration(portal);
		const held = run.sent.get(registration);

		if (held) return held;

		const sent = this.core.store.list({ registration, kind: "message" }).then((mappings) =>
			mappings.filter((mapping) => {
				const record = parseColibriRecordKey(mapping.rkey);
				const at = record ? tidMillis(record.rkey) : null;

				return mapping.origin === "colibri" && at !== null && at >= run.since;
			}),
		);

		run.sent.set(registration, sent);

		return sent;
	}

	private async deleteMissing(run: Run, portal: Portal, mappings: Mapping[]): Promise<void> {
		const core = this.core;
		const { messages, partial } = await this.recentMessages(run, portal.channel);

		if (partial) return;

		const listed = new Set(messages.map((message) => recordKeyOf(portal, message)));

		for (const mapping of mappings) {
			const record = parseColibriRecordKey(mapping.rkey);

			if (!record || listed.has(mapping.rkey)) continue;

			core.metrics.count("caughtUp", { kind: "deletion" });

			await core.guard(portal, "colibri.message.delete", () =>
				this.outbound.delete(portal, { did: record.did, rkey: record.rkey }),
			);
		}
	}
}
