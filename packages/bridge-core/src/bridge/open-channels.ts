import type { RegistrationRef } from "../client.js";
import {
	canOpen,
	canOpenLifecycle,
	type OpenChannelRef,
	type OpenChannelsChange,
} from "../connector.js";
import { BoundedSet } from "../open.js";
import type { BridgeCore } from "./core.js";
import { registrationKey } from "./keys.js";
import type { OpenChannel, OpenSnapshot, OpenTarget } from "./types.js";

type TaskTarget = RegistrationRef & { channel?: string };

const ECHO_CAPACITY = 1000;
const MISS_REFRESH_COOLDOWN_MS = 10_000;

export class OpenChannels {
	private snapshot: OpenSnapshot | null = null;
	private readonly missRefreshes = new Map<string, number>();

	readonly deleted = new BoundedSet(ECHO_CAPACITY);
	readonly hidden = new BoundedSet(ECHO_CAPACITY);
	readonly threadEchoes = new BoundedSet(ECHO_CAPACITY);

	constructor(private readonly core: BridgeCore) {}

	collectChannels(): Map<string, OpenChannel[]> {
		const open = new Map<string, OpenChannel[]>();

		if (!canOpen(this.core.options.connector)) return open;

		for (const registration of this.core.registrations) {
			if (!registration.enabled) continue;

			for (const channel of new Set(registration.channels ?? [])) {
				const entry = {
					community: registration.community,
					registration: registration.id,
					mirrorModeration: registration.mirrorModeration ?? false,
				};

				open.set(channel, [...(open.get(channel) ?? []), entry]);
			}
		}

		return open;
	}

	async collectThreads(): Promise<Map<string, OpenTarget[]>> {
		const threads = new Map<string, OpenTarget[]>();

		for (const [channel, entries] of this.core.openChannels) {
			const community = entries[0]?.community;

			if (!community) continue;

			for (const space of await this.listThreads(community, channel)) {
				const targets = entries.map((open) => ({ ...open, channel, thread: space }));

				threads.set(space, [...(threads.get(space) ?? []), ...targets]);
			}
		}

		return threads;
	}

	announce(): void {
		const next: OpenSnapshot = new Map();

		for (const registration of this.core.registrations) {
			if (!registration.enabled) continue;

			next.set(registrationKey(registration.community, registration.id), {
				community: registration.community,
				registration: registration.id,
				channels: [...new Set(registration.channels ?? [])],
			});
		}

		const previous = this.snapshot;
		const connector = this.core.options.connector;

		this.snapshot = next;

		if (!previous || !canOpenLifecycle(connector)) return;

		const changes: OpenChannelsChange[] = [];

		for (const [key, current] of next) {
			const before = previous.get(key);
			const added = current.channels.filter((channel) => !before?.channels.includes(channel));

			const removed = (before?.channels ?? []).filter(
				(channel) => !current.channels.includes(channel),
			);

			if (before && added.length === 0 && removed.length === 0) continue;

			changes.push({
				community: current.community,
				registration: current.registration,
				kind: before ? "updated" : "installed",
				channels: current.channels,
				added,
				removed,
			});
		}

		for (const [key, before] of previous) {
			if (next.has(key)) continue;

			changes.push({
				community: before.community,
				registration: before.registration,
				kind: "removed",
				channels: [],
				added: [],
				removed: before.channels,
			});
		}

		for (const change of changes) {
			this.task(change, `lifecycle.${change.kind}`, () => connector.openChannelsChanged(change));
		}
	}

	channelsOf(community: string, registration: string): string[] {
		return [...this.core.openChannels]
			.filter(([, entries]) =>
				entries.some((open) => open.community === community && open.registration === registration),
			)
			.map(([channel]) => channel);
	}

	targets(space: string): OpenTarget[] {
		return [
			...(this.core.openChannels.get(space) ?? []).map((open) => ({ ...open, channel: space })),
			...(this.core.openThreads.get(space) ?? []),
		];
	}

	async resolve(ref: OpenChannelRef): Promise<OpenTarget> {
		await this.core.configured;

		try {
			return this.targetFor(ref);
		} catch (error) {
			if (!this.mayRefreshFor(ref)) throw error;
		}

		await this.core.refresh();

		return this.targetFor(ref);
	}

	private targetFor(ref: OpenChannelRef): OpenTarget {
		const open = this.core.openChannels
			.get(ref.channel)
			?.find((held) => held.community === ref.community && held.registration === ref.registration);

		if (!open) {
			throw new Error(
				`${ref.channel} is not an open channel of registration ${ref.registration} in ${ref.community}`,
			);
		}

		if (
			ref.thread &&
			!this.core.openThreads
				.get(ref.thread)
				?.some(
					(held) =>
						held.community === ref.community &&
						held.registration === ref.registration &&
						held.channel === ref.channel,
				)
		) {
			throw new Error(`${ref.thread} is not a thread of the open channel ${ref.channel}`);
		}

		return { ...open, channel: ref.channel, ...(ref.thread ? { thread: ref.thread } : {}) };
	}

	ref(target: OpenTarget): OpenChannelRef {
		return {
			community: target.community,
			registration: target.registration,
			channel: target.channel,
			...(target.thread ? { thread: target.thread } : {}),
		};
	}

	echoKey(target: RegistrationRef, ...parts: string[]): string {
		return [registrationKey(target.community, target.registration), ...parts].join(" ");
	}

	task(target: TaskTarget, action: string, work: () => Promise<void>): void {
		const core = this.core;

		const key = [
			"open",
			registrationKey(target.community, target.registration),
			...(target.channel ? [target.channel] : []),
		].join(" ");

		void core.queues.run(key, async () => {
			try {
				await work();
			} catch (error) {
				core.log.warn(
					{
						registration: target.registration,
						channel: target.channel,
						action,
						error: error instanceof Error ? error.message : String(error),
					},
					"bridge.openChannel.failed",
				);
			}
		});
	}

	trackThread(target: OpenTarget, space: string): boolean {
		const held = this.core.openThreads.get(space) ?? [];

		if (held.some((entry) => this.sameRegistration(entry, target))) return false;

		this.core.openThreads.set(space, [...held, { ...target, thread: space }]);
		this.core.subscribe();

		return true;
	}

	untrackThread(target: RegistrationRef, space: string): void {
		const rest = (this.core.openThreads.get(space) ?? []).filter(
			(entry) => !this.sameRegistration(entry, target),
		);

		if (rest.length > 0) this.core.openThreads.set(space, rest);
		else this.core.openThreads.delete(space);

		this.core.subscribe();
	}

	private mayRefreshFor(ref: OpenChannelRef): boolean {
		const key = [
			registrationKey(ref.community, ref.registration),
			ref.channel,
			...(ref.thread ? [ref.thread] : []),
		].join(" ");

		const now = Date.now();
		const last = this.missRefreshes.get(key);

		if (last !== undefined && now - last < MISS_REFRESH_COOLDOWN_MS) return false;

		this.missRefreshes.delete(key);
		this.missRefreshes.set(key, now);

		for (const oldest of this.missRefreshes.keys()) {
			if (this.missRefreshes.size <= ECHO_CAPACITY) break;

			this.missRefreshes.delete(oldest);
		}

		return true;
	}

	private sameRegistration(a: RegistrationRef, b: RegistrationRef): boolean {
		return a.community === b.community && a.registration === b.registration;
	}

	private async listThreads(community: string, channel: string): Promise<string[]> {
		const spaces: string[] = [];
		const seen = new Set<string>();
		let cursor: string | undefined;

		try {
			do {
				const page = await this.core.options.client.listThreads({
					community,
					channel,
					limit: 100,
					...(cursor ? { cursor } : {}),
				});

				for (const thread of page.threads) {
					if (thread.channel === channel) spaces.push(thread.space);
				}

				cursor = page.threads.length > 0 ? page.cursor : undefined;

				if (cursor && seen.has(cursor)) break;
				if (cursor) seen.add(cursor);
			} while (cursor);
		} catch (error) {
			this.core.log.warn(
				{ channel, error: error instanceof Error ? error.message : String(error) },
				"bridge.openThreads.listFailed",
			);
		}

		return spaces;
	}
}
