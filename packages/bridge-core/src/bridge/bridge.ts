import { ColibriRequestError, type RegistrationView } from "../client.js";
import {
	type BridgeConnection,
	type BridgeContext,
	canOpen,
	canRelay,
	type InboundEvent,
} from "../connector.js";
import { EventStream, type EventStreamOptions, frameKind, type ServerFrame } from "../events.js";
import { MemoryBridgeStore } from "../store.js";
import { AvatarSync } from "./avatars.js";
import { Backfills } from "./backfill.js";
import { CatchUp } from "./catch-up.js";
import { BridgeCore } from "./core.js";
import { FrameRouter } from "./frames.js";
import { Inbound } from "./inbound.js";
import { InboundOutbox } from "./inbound-outbox.js";
import { InboundThreads } from "./inbound-threads.js";
import { registrationKey, remoteLocationKey } from "./keys.js";
import { OpenChannels } from "./open-channels.js";
import { OpenEmitter } from "./open-emit.js";
import { OpenFrames } from "./open-frames.js";
import { OpenReads } from "./open-reads.js";
import { Outbound } from "./outbound.js";
import { linkedPortals, threadPortals } from "./portals.js";
import { MessagePreparer } from "./prepare.js";
import { RoomPushes } from "./rooms.js";
import type { BridgeHealth, BridgeOptions } from "./types.js";

const VISIBILITY_RETRIES = 5;
const INSTALLED_PLATFORM = "external";

export class Bridge {
	private readonly core: BridgeCore;
	private readonly stream: Pick<EventStream, "start" | "stop" | "setChannels">;
	private readonly outbox: InboundOutbox;
	private readonly catchUp: CatchUp;
	private readonly backfills: Backfills;
	private readonly open: OpenChannels;
	private readonly openReads: OpenReads;
	private readonly frames: FrameRouter;
	private readonly rooms: RoomPushes;
	private readonly openEmitter: OpenEmitter;
	private readonly settling = new Set<Promise<void>>();
	private refreshing: Promise<void> | null = null;
	private refreshAgain: Promise<void> | null = null;
	private streamConnected = false;
	private streamOpened = false;

	constructor(private readonly options: BridgeOptions) {
		if (!canRelay(options.connector) && !canOpen(options.connector)) {
			throw new Error(
				`The ${options.connector.platform} connector neither relays rooms nor handles open channels`,
			);
		}

		if (canRelay(options.connector) && !options.store) {
			throw new Error(
				`The ${options.connector.platform} connector relays rooms and needs a store for its message mappings`,
			);
		}

		const core = new BridgeCore(
			options,
			options.store ?? new MemoryBridgeStore(),
			() => this.stream,
		);

		const avatars = new AvatarSync(core);
		const threads = new InboundThreads(core, avatars);
		const preparer = new MessagePreparer(core, avatars);

		core.refresh = () => this.refresh();
		this.core = core;

		const inbound = new Inbound(core, avatars, threads, preparer);
		const outbound = new Outbound(core);

		this.outbox = new InboundOutbox(core, (portal, event) => inbound.handle(portal, event));
		this.catchUp = new CatchUp(core, outbound);
		this.backfills = new Backfills(core, avatars, threads, preparer);
		this.open = new OpenChannels(core);
		this.openReads = new OpenReads(core, this.open);

		this.frames = new FrameRouter(
			core,
			outbound,
			new OpenFrames(core, this.open, this.openReads),
			(frame) => this.onBridgeEvent(frame),
		);

		this.rooms = new RoomPushes(core);
		this.openEmitter = new OpenEmitter(core, this.open, avatars);

		const streamOptions: EventStreamOptions = {
			client: options.client,
			onFrame: (frame) => {
				this.catchUp.heard(frameKind(frame) ?? "");
				this.frames.route(frame);
			},
			onOpen: () => this.onStreamOpen(),
			onClose: (reason) => this.onStreamClose(reason),
			onMove: (move) => {
				core.metrics.count("streamMoves", { reason: move.reason });
				core.log.info(move, "bridge.stream.moving");
			},
		};

		this.stream = options.createEventStream
			? options.createEventStream(streamOptions)
			: new EventStream(streamOptions);
	}

	get context(): BridgeContext {
		const core = this.core;

		return {
			did: this.options.client.did,
			log: core.log,
			metrics: core.metrics,
			emit: (event) => this.emit(event),
			openEmit: (event) => this.openEmitter.emit(event),
			pair: (remote) => this.options.client.createPairing({ platform: core.platform, ...remote }),
			linkedRooms: (remoteSpace) =>
				[...core.byRemote.values()]
					.flat()
					.filter((portal) => portal.remoteSpace === remoteSpace)
					.map(({ community, registration, channel, remoteRoom, remoteName }) => ({
						community,
						registration,
						channel,
						remoteRoom,
						remoteName,
					})),
			connections: (remoteSpace) => this.connections(remoteSpace),
			channels: (community, registration) =>
				this.options.client.listChannels({ community, registration }),
			openChannels: (community, registration) => this.open.channelsOf(community, registration),
			message: (ref) => this.openReads.lookup(ref),
			history: (request) => this.openReads.history(request),
			member: (ref) => this.openReads.member(ref),
			disconnect: (remoteSpace, community) => this.leave(remoteSpace, community),
		};
	}

	async start(): Promise<void> {
		this.core.stopped = false;
		await this.options.connector.start(this.context);
		await this.loadWhenReachable();
		this.stream.start();
	}

	async stop(): Promise<void> {
		this.core.stop();
		this.core.settleConfiguration();
		this.stream.stop();
		this.streamConnected = false;
		await this.catchUp.closed();
		await this.catchUp.settled();
		await this.backfills.stop();
		await this.core.queues.drain();
		await this.options.connector.stop();
		this.outbox.close();
	}

	async idle(): Promise<void> {
		while (
			this.refreshing ||
			this.refreshAgain ||
			this.settling.size > 0 ||
			this.rooms.pending.length > 0
		) {
			await Promise.all([
				this.refreshing,
				this.refreshAgain,
				...this.settling,
				...this.rooms.pending,
			]);
		}

		await this.catchUp.settled();
		await this.backfills.settled();
		await this.core.queues.drain();
	}

	health(): BridgeHealth {
		const platform = this.options.connector.health?.();
		const { registrations } = this.core;

		return {
			streamConnected: this.streamConnected,
			registrations: registrations.length,
			enabledRegistrations: registrations.filter((entry) => entry.enabled).length,
			linkedChannels: this.core.byChannel.size,
			backfillsActive: this.backfills.activeCount,
			backfillsWaiting: this.backfills.waitingCount,
			pendingEvents: this.outbox.size,
			...(platform ? { platform } : {}),
		};
	}

	refresh(): Promise<void> {
		if (!this.refreshing) {
			this.refreshing = this.loadConfiguration().finally(() => {
				this.refreshing = null;
			});

			return this.refreshing;
		}

		this.refreshAgain ??= this.refreshing
			.catch(() => {})
			.then(() => {
				this.refreshAgain = null;

				return this.refresh();
			});

		return this.refreshAgain;
	}

	emit(event: InboundEvent): void {
		if (!canRelay(this.options.connector) || this.outbox.hold(event)) return;

		this.route(event, Date.now());
	}

	private route(event: InboundEvent, receivedAt: number): void {
		const core = this.core;

		if (event.type === "roomsChanged") {
			for (const registration of core.registrations) {
				if (registration.remoteSpace !== event.remoteSpace) continue;

				this.rooms.queue(registration);
			}

			return;
		}

		if (event.type === "spaceLeft") {
			void this.leave(event.remoteSpace).catch((error) =>
				core.log.warn(
					{ remoteSpace: event.remoteSpace, error: String(error) },
					"bridge.registration.leaveFailed",
				),
			);

			return;
		}

		for (const portal of core.byRemote.get(
			remoteLocationKey(event.remoteSpace, event.remoteRoom),
		) ?? []) {
			this.outbox.add(portal, event, receivedAt);
		}
	}

	private serves(registration: RegistrationView): boolean {
		return (
			registration.platform === this.core.platform || registration.platform === INSTALLED_PLATFORM
		);
	}

	private async loadWhenReachable(): Promise<void> {
		for (let attempt = 0; !this.core.stopped; attempt++) {
			try {
				await this.refresh();

				return;
			} catch (error) {
				const delay = Math.min(1000 * 2 ** attempt, 30_000);

				this.core.log.warn(
					{ error: error instanceof Error ? error.message : String(error), retryInMs: delay },
					"bridge.configuration.unavailable",
				);

				await this.core.pause(delay);
			}
		}
	}

	private onStreamClose(reason: string): void {
		if (this.streamConnected) void this.catchUp.closed();

		this.streamConnected = false;
		this.core.metrics.count("streamCloses");
		this.core.log.warn({ reason }, "bridge.stream.closed");
	}

	private onStreamOpen(): void {
		const reconnected = !this.streamConnected;

		const refreshed = this.streamOpened
			? this.refresh().catch((error) => this.refreshFailed(error))
			: Promise.resolve();

		this.streamConnected = true;
		this.streamOpened = true;
		this.core.log.info({}, "bridge.stream.open");

		if (reconnected) this.catchUp.opened(refreshed);
	}

	private onBridgeEvent(frame: ServerFrame): void {
		const settled = this.refreshUntilSeen(frame)
			.catch((error) => this.refreshFailed(error))
			.finally(() => this.settling.delete(settled));

		this.settling.add(settled);
	}

	private async refreshUntilSeen(frame: ServerFrame): Promise<void> {
		const core = this.core;
		const community = typeof frame.community === "string" ? frame.community : null;
		const registration = typeof frame.registration === "string" ? frame.registration : null;
		const deleted = frame.event === "delete";

		for (let attempt = 0; ; attempt++) {
			await this.refresh();

			if (!community || !registration || core.stopped) return;

			const held = core.registrations.some(
				(entry) => entry.community === community && entry.id === registration,
			);

			if (held !== deleted) return;

			if (attempt >= VISIBILITY_RETRIES) {
				core.metrics.count("registrationsNotVisible", { event: String(frame.event) });

				core.log.warn(
					{ community, registration, event: frame.event, attempts: attempt + 1 },
					"bridge.registration.notVisible",
				);

				return;
			}

			await core.sleep(1000 * 2 ** attempt);
		}
	}

	private async loadConfiguration(): Promise<void> {
		const core = this.core;
		const startedAt = Date.now();
		const all = await this.options.client.getConfiguration();
		const pending = await this.outbox.restore();

		core.registrations = all.filter((registration) => this.serves(registration));
		await this.purgeRevoked(all);

		const relaying = canRelay(this.options.connector);
		const { byChannel, byRemote } = linkedPortals(core, relaying);
		const threads = await threadPortals(core, byChannel, relaying);

		core.byChannel = byChannel;
		core.byRemote = byRemote;
		core.threads = threads;
		core.openChannels = this.open.collectChannels();
		core.openThreads = await this.open.collectThreads();
		core.subscribe();
		this.open.announce();
		core.settleConfiguration();
		this.outbox.open(pending, (event, receivedAt) => this.route(event, receivedAt));
		this.backfills.start();

		for (const registration of core.registrations) {
			if (!relaying) break;

			this.rooms.queue(registration);
		}

		core.log.info(
			{
				registrations: core.registrations.length,
				channels: byChannel.size,
				durationMs: Date.now() - startedAt,
			},
			"bridge.configured",
		);

		core.metrics.record("refreshDuration", (Date.now() - startedAt) / 1000);
	}

	private async purgeRevoked(registrations: RegistrationView[]): Promise<void> {
		const held = new Set(
			registrations.map((registration) => registrationKey(registration.community, registration.id)),
		);

		for (const registration of await this.core.store.registrations()) {
			if (held.has(registration)) continue;

			await this.core.store.purge(registration);
			this.core.log.info({ registration }, "bridge.registration.purged");
		}
	}

	private connections(remoteSpace: string): BridgeConnection[] {
		return this.core.registrations
			.filter((registration) => registration.remoteSpace === remoteSpace)
			.map((registration) => ({
				community: registration.community,
				...(registration.communityName ? { communityName: registration.communityName } : {}),
				registration: registration.id,
			}));
	}

	private async leave(remoteSpace: string, community?: string): Promise<number> {
		const leaving = this.core.registrations.filter(
			(registration) =>
				registration.remoteSpace === remoteSpace &&
				(community === undefined || registration.community === community),
		);

		for (const registration of leaving) {
			try {
				await this.options.client.leave({
					community: registration.community,
					registration: registration.id,
				});
			} catch (error) {
				if (!(error instanceof ColibriRequestError && error.error === "RegistrationNotFound")) {
					throw error;
				}
			}

			this.core.log.info(
				{ community: registration.community, registration: registration.id },
				"bridge.registration.left",
			);
		}

		if (leaving.length > 0) await this.refresh();

		return leaving.length;
	}

	private refreshFailed(error: unknown): void {
		this.core.metrics.count("refreshFailures");
		this.core.log.warn({ error: String(error) }, "bridge.refreshFailed");
	}
}
