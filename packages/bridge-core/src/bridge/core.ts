import {
	ColibriRequestError,
	isRetryable,
	type RegistrationRef,
	type RegistrationView,
} from "../client.js";
import type { BridgeLogger, BridgeMetrics, RemoteLocation } from "../connector.js";
import type { EventStream } from "../events.js";
import { type BridgeStore, canonicalSpaceRefs } from "../store.js";
import { registrationKey } from "./keys.js";
import { SerialQueues } from "./serial-queues.js";
import type { BridgeOptions, OpenChannel, OpenTarget, Portal } from "./types.js";

type StreamChannels = Pick<EventStream, "setChannels">;

const BACKFILL_RETRIES = 8;
const MAX_HINTED_WAITS = 30;

const silentLogger: BridgeLogger = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

const silentMetrics: BridgeMetrics = {
	count: () => {},
	record: () => {},
};

const needsSignIn = (error: unknown): boolean => {
	return error instanceof ColibriRequestError && error.error === "CredentialsUnavailable";
};

export class BridgeCore {
	private readonly interrupts = new Set<() => void>();
	private markConfigured: () => void = () => {};

	readonly configured: Promise<void>;
	readonly log: BridgeLogger;
	readonly metrics: BridgeMetrics;
	readonly queues = new SerialQueues();
	readonly sleep: (ms: number) => Promise<void>;

	registrations: RegistrationView[] = [];
	byChannel = new Map<string, Portal[]>();
	byRemote = new Map<string, Portal[]>();
	threads = new Map<string, Portal[]>();
	openChannels = new Map<string, OpenChannel[]>();
	openThreads = new Map<string, OpenTarget[]>();
	stopped = false;
	refresh: () => Promise<void> = async () => {};

	constructor(
		readonly options: BridgeOptions,
		readonly store: BridgeStore,
		private readonly stream: () => StreamChannels,
	) {
		this.configured = new Promise((resolve) => {
			this.markConfigured = resolve;
		});

		this.log = options.log ?? silentLogger;
		this.metrics = options.metrics ?? silentMetrics;
		this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	}

	settleConfiguration(): void {
		this.markConfigured();
	}

	stop(): void {
		this.stopped = true;

		for (const interrupt of [...this.interrupts]) interrupt();
	}

	pause(ms: number): Promise<void> {
		if (this.stopped) return Promise.resolve();

		return new Promise((resolve) => {
			const done = () => {
				this.interrupts.delete(done);
				resolve();
			};

			this.interrupts.add(done);
			void this.sleep(ms).then(done, done);
		});
	}

	get platform(): string {
		return this.options.connector.platform;
	}

	get emitRetries(): number {
		return this.options.maxRetries ?? 3;
	}

	ref(owner: RegistrationRef): RegistrationRef {
		return { community: owner.community, registration: owner.registration };
	}

	mappingRegistration(owner: RegistrationRef): string {
		return registrationKey(owner.community, owner.registration);
	}

	holds(key: string): boolean {
		return this.registrations.some((entry) => {
			return registrationKey(entry.community, entry.id) === key;
		});
	}

	portalsFor(space: string): Portal[] {
		const canonical = canonicalSpaceRefs(space);

		return this.byChannel.get(canonical) ?? this.threads.get(canonical) ?? [];
	}

	location(portal: Portal): RemoteLocation {
		return {
			remoteSpace: portal.remoteSpace,
			remoteRoom: portal.remoteRoom,
			...(portal.remoteThread ? { remoteThread: portal.remoteThread } : {}),
		};
	}

	threadPortal(parent: Portal, space: string, remoteThread: string): Portal {
		return { ...parent, channel: space, parentChannel: parent.channel, remoteThread };
	}

	addThread(parent: Portal, space: string, remoteThread: string): Portal {
		const held = this.threads.get(space) ?? [];
		const existing = held.find((portal) => portal.key === parent.key);

		if (existing) return existing;

		const portal = this.threadPortal(parent, space, remoteThread);

		this.threads.set(space, [...held, portal]);
		this.subscribe();

		return portal;
	}

	dropThread(space: string, portal: Portal): void {
		const rest = (this.threads.get(space) ?? []).filter((held) => held.key !== portal.key);

		if (rest.length > 0) this.threads.set(space, rest);
		else this.threads.delete(space);

		this.subscribe();
	}

	subscribe(): void {
		this.stream().setChannels([
			...new Set([
				...this.byChannel.keys(),
				...this.threads.keys(),
				...this.openChannels.keys(),
				...this.openThreads.keys(),
			]),
		]);
	}

	async guard(portal: Portal, action: string, work: () => Promise<void>): Promise<void> {
		const attempts = (this.options.maxRetries ?? 3) + 1;

		for (let attempt = 1; attempt <= attempts; attempt++) {
			try {
				await work();
				this.countRelay(action, "ok");

				return;
			} catch (error) {
				if (isRetryable(error) && attempt < attempts) {
					await this.pause((error.retryAfterSeconds ?? 2 ** attempt) * 1000);

					continue;
				}

				this.relayFailed(portal, action, error);

				return;
			}
		}
	}

	relayFailed(portal: Portal, action: string, error: unknown): void {
		this.log.warn(
			{
				action,
				channel: portal.channel,
				registration: portal.registration,
				error: error instanceof Error ? error.message : String(error),
				...(error instanceof ColibriRequestError ? { code: error.error } : {}),
			},
			"bridge.action.failed",
		);

		this.countRelay(action, needsSignIn(error) ? "signInNeeded" : "failed");
	}

	onQueue<T>(key: string, work: () => Promise<T>): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			void this.queues.run(key, () => work().then(resolve, reject));
		});
	}

	async retrying<T>(work: () => Promise<T>, retries = BACKFILL_RETRIES): Promise<T> {
		let attempt = 0;
		let hinted = 0;

		for (;;) {
			try {
				return await work();
			} catch (error) {
				if (!isRetryable(error) || this.stopped) throw error;

				if (error.retryAfterSeconds && hinted < MAX_HINTED_WAITS) {
					hinted++;
					await this.pause(error.retryAfterSeconds * 1000);

					continue;
				}

				attempt++;

				if (attempt > retries) throw error;

				await this.pause(Math.min(2 ** attempt, 60) * 1000);
			}
		}
	}

	countRelay(action: string, outcome: "ok" | "failed" | "signInNeeded"): void {
		const direction = action.startsWith("colibri.") ? "outbound" : "inbound";

		this.metrics.count("relays", { direction, action, outcome });
	}
}
