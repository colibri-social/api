import { ColibriRequestError, isRetryable } from "../client.js";
import type { InboundEvent } from "../connector.js";
import type { PendingEvent } from "../store.js";
import type { BridgeCore } from "./core.js";
import type { Portal } from "./types.js";

type HeldEvent = { event: InboundEvent; receivedAt: number };

type Delivery = HeldEvent & { portal: Portal; restored: boolean };

const MAX_EVENT_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_RETRY_WAIT_SECONDS = 60;

const announcesOutage = (error: ColibriRequestError): boolean => {
	return error.error === "ReadOnly";
};

export class InboundOutbox {
	private readonly held: HeldEvent[] = [];
	private readonly kept = new Set<string>();
	private readonly expiring = new Set<string>();
	private probe: Promise<boolean> | null = null;
	private opened = false;
	private count = 0;

	constructor(
		private readonly core: BridgeCore,
		private readonly handle: (portal: Portal, event: InboundEvent) => Promise<void>,
	) {}

	get size(): number {
		return this.count + this.held.length;
	}

	hold(event: InboundEvent): boolean {
		if (this.opened) return false;

		this.held.push({ event, receivedAt: Date.now() });

		return true;
	}

	async restore(): Promise<PendingEvent[]> {
		return this.opened ? [] : this.core.store.pending();
	}

	open(restored: PendingEvent[], route: (event: InboundEvent, receivedAt: number) => void): void {
		if (this.opened) return;

		const portals = new Map(
			[...this.core.byChannel.values()].flat().map((portal) => [portal.key, portal]),
		);

		this.opened = true;

		for (const { id, portal: key, event, receivedAt } of restored) {
			const portal = portals.get(key);

			if (portal) {
				this.queue({ portal, event, receivedAt, restored: true }, Promise.resolve(id));
			} else {
				void this.forget(id);
			}
		}

		for (const { event, receivedAt } of this.held.splice(0)) route(event, receivedAt);
	}

	close(): void {
		this.opened = false;
		this.count = 0;
		this.kept.clear();
		this.expiring.clear();
	}

	add(portal: Portal, event: InboundEvent, receivedAt: number): void {
		const saved = this.core.store
			.addPending({ portal: portal.key, receivedAt, event })
			.catch((error) => {
				this.core.log.warn({ error: String(error) }, "bridge.inbound.saveFailed");

				return null;
			});

		this.queue({ portal, event, receivedAt, restored: false }, saved);
	}

	private queue(delivery: Delivery, saved: Promise<number | null>): void {
		const key = delivery.portal.key;

		this.count++;

		void this.core.queues.run(key, async () => {
			const id = await saved;

			if (this.kept.has(key)) return;

			if (!(await this.deliver(delivery))) {
				this.kept.add(key);

				return;
			}

			this.count--;

			if (id !== null) await this.forget(id);
		});
	}

	private async forget(id: number): Promise<void> {
		await this.core.store.removePending(id).catch((error) => {
			this.core.log.warn({ error: String(error) }, "bridge.inbound.forgetFailed");
		});
	}

	private async deliver({ portal, event, receivedAt, restored }: Delivery): Promise<boolean> {
		const core = this.core;
		const limit = core.options.maxRetries ?? 3;
		let refused = 0;

		for (let attempt = 1; ; attempt++) {
			if (Date.now() - receivedAt > MAX_EVENT_AGE_MS) {
				this.expired(portal, receivedAt);

				return true;
			}

			try {
				await this.handle(portal, event);
				core.countRelay(event.type, "ok");
				this.expiring.delete(portal.key);

				if (restored || attempt > 1) core.metrics.count("inboundReplayed");

				return true;
			} catch (error) {
				if (isRetryable(error)) {
					if (core.stopped) return false;
					if (await this.refusedWhileUp(error)) refused++;

					if (refused <= limit) {
						const backoff = Math.min(2 ** attempt, MAX_RETRY_WAIT_SECONDS);

						await core.pause((error.retryAfterSeconds ?? backoff) * 1000);

						continue;
					}
				}

				core.relayFailed(portal, event.type, error);

				return true;
			}
		}
	}

	private async refusedWhileUp(error: ColibriRequestError): Promise<boolean> {
		if (error.status === 429) return true;
		if (announcesOutage(error)) return false;

		this.probe ??= this.reachable().finally(() => {
			this.probe = null;
		});

		return this.probe;
	}

	private async reachable(): Promise<boolean> {
		try {
			await this.core.options.client.getConfiguration();

			return true;
		} catch (error) {
			return !(error instanceof ColibriRequestError && error.status >= 500);
		}
	}

	private expired(portal: Portal, receivedAt: number): void {
		const core = this.core;

		core.metrics.count("inboundExpired");

		if (this.expiring.has(portal.key)) return;

		this.expiring.add(portal.key);

		core.log.warn(
			{
				channel: portal.channel,
				registration: portal.registration,
				receivedAt: new Date(receivedAt).toISOString(),
			},
			"bridge.inbound.expired",
		);
	}
}
