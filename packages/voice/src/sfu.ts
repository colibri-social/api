import type {
	Consumer,
	DtlsParameters,
	MediaKind,
	Producer,
	RtpCapabilities,
	RtpParameters,
	WebRtcTransport,
} from "mediasoup/types";
import { parseVoiceSfuConfig, type VoiceSfuConfig, type VoiceSfuConfigInput } from "./config.js";
import {
	buildWebRtcTransportOptions,
	type ConsumerPreference,
	type ModerationStore,
	mediaCodecs,
	type PacketLossSample,
	type ParticipantLeftReason,
	type ProducerSnapshot,
	type RestrictionStore,
	type ServerVoiceState,
	type TransportDirection,
	type TransportSample,
	type VideoSamples,
	type VoicePatch,
	type VoiceRestriction,
	VoiceRoom,
	type VoiceSharing,
	type VoiceState,
	type VoiceStateOrigin,
} from "./room.js";
import { TypedEmitter } from "./typed-emitter.js";
import {
	type PooledRouter,
	WorkerPool,
	type WorkerPoolLike,
	type WorkerUsage,
} from "./worker-pool.js";

export type VoiceSfuEvents = {
	"room-created": [{ channel: string }];
	"room-closed": [{ channel: string }];
	"room-close-failed": [{ channel: string; error: unknown }];
	"worker-died": [{ pid: number; error: Error }];
	"worker-restarted": [{ pid: number }];
	"participant-joined": [{ channel: string; did: string }];
	"participant-left": [{ channel: string; did: string; reason?: ParticipantLeftReason }];
	"producer-added": [
		{
			channel: string;
			did: string;
			producerId: string;
			kind: MediaKind;
			source: string;
			paused: boolean;
		},
	];
	"producer-removed": [{ channel: string; did: string; producerId: string; source: string }];
	"codec-unsupported": [{ channel: string; did: string; producerId: string }];
	"producer-demand": [
		{ channel: string; did: string; producerId: string; maxSpatialLayer: number },
	];
	"speaking-changed": [{ channel: string; did: string; speaking: boolean }];
	"voice-state-changed": [{ channel: string; did: string; origin: VoiceStateOrigin } & VoiceState];
};

export type VoiceSfuStats = {
	calls: number;
	participants: number;
	transports: TransportSample[];
	packetLoss: PacketLossSample[];
	video: VideoSamples;
	workers: WorkerUsage[];
};

export type VoiceSfuDependencies = {
	workerPool?: WorkerPoolLike;
};

export class VoiceSfu extends TypedEmitter<VoiceSfuEvents> {
	private readonly config: VoiceSfuConfig;
	private readonly workerPool: WorkerPoolLike;
	private readonly rooms = new Map<string, VoiceRoom>();
	private readonly roomCreations = new Map<string, Promise<VoiceRoom>>();
	private readonly roomGraceTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly presence = new Map<string, string>();
	private readonly moderation = new Map<string, ModerationStore>();
	private readonly restrictions = new Map<string, RestrictionStore>();
	private closed = false;

	private constructor(config: VoiceSfuConfig, workerPool: WorkerPoolLike) {
		super();
		this.config = config;
		this.workerPool = workerPool;
	}

	static async create(
		input: VoiceSfuConfigInput = {},
		deps: VoiceSfuDependencies = {},
	): Promise<VoiceSfu> {
		const config = parseVoiceSfuConfig(input);

		const workerPool =
			deps.workerPool ??
			(await WorkerPool.create({
				workerCount: config.workerCount,
				webRtcServer: {
					listenIp: config.listenIp,
					basePort: config.rtcPort,
					...(config.announcedIp ? { announcedIp: config.announcedIp } : {}),
				},
			}));

		const sfu = new VoiceSfu(config, workerPool);

		if (workerPool instanceof WorkerPool) {
			workerPool.on("worker-died", (event) => sfu.emit("worker-died", event));
			workerPool.on("worker-restarted", (event) => sfu.emit("worker-restarted", event));
		}

		return sfu;
	}

	get iceServers(): readonly unknown[] {
		return this.config.iceServers;
	}

	get channels(): string[] {
		return [...this.rooms.keys()];
	}

	hasRoom(channel: string): boolean {
		return this.rooms.has(channel);
	}

	setModeration(channel: string, did: string, state: ServerVoiceState): void {
		const store = this.moderationFor(channel);

		if (state.serverMuted || state.serverDeafened) {
			store.set(did, { serverMuted: state.serverMuted, serverDeafened: state.serverDeafened });
		} else {
			store.delete(did);
		}
	}

	moderationOf(channel: string, did: string): ServerVoiceState {
		const state = this.moderation.get(channel)?.get(did);

		return {
			serverMuted: state?.serverMuted ?? false,
			serverDeafened: state?.serverDeafened ?? false,
		};
	}

	async setRestriction(channel: string, did: string, restriction: VoiceRestriction): Promise<void> {
		const room = this.rooms.get(channel);

		if (room) {
			await room.setRestriction(did, restriction);

			return;
		}

		const store = this.restrictionsFor(channel);

		if (restriction.muted || restriction.deafened) store.set(did, { ...restriction });
		else store.delete(did);
	}

	restrictionOf(channel: string, did: string): VoiceRestriction {
		const room = this.rooms.get(channel);

		if (room) {
			return room.getRestriction(did);
		}

		return this.restrictions.get(channel)?.get(did) ?? { muted: false, deafened: false };
	}

	presenceOf(did: string): string | undefined {
		return this.presence.get(did);
	}

	async rtpCapabilities(channel: string): Promise<RtpCapabilities> {
		const room = await this.getOrCreateRoom(channel);

		return room.rtpCapabilities;
	}

	async listProducers(channel: string): Promise<ProducerSnapshot[]> {
		const room = this.rooms.get(channel);

		return room ? room.snapshotProducers() : [];
	}

	getVoiceState(channel: string, did: string): VoiceState {
		const room = this.rooms.get(channel);

		return room
			? room.getVoiceState(did)
			: { muted: false, deafened: false, serverMuted: false, serverDeafened: false };
	}

	getSharing(channel: string, did: string): VoiceSharing {
		return this.rooms.get(channel)?.getSharing(did) ?? { camera: false, screen: false };
	}

	async join(channel: string, did: string): Promise<void> {
		const previousChannel = this.claimPresence(channel, did);
		const room = await this.getOrCreateRoom(channel);

		if (previousChannel) {
			await this.rooms.get(previousChannel)?.leave(did, "superseded");
		}

		room.admit(did);
	}

	async createTransport(
		channel: string,
		did: string,
		direction: TransportDirection,
	): Promise<WebRtcTransport> {
		const previousChannel = this.claimPresence(channel, did);
		const room = await this.getOrCreateRoom(channel);

		if (previousChannel) {
			await this.rooms.get(previousChannel)?.leave(did, "superseded");
		}

		return room.createTransport(did, direction);
	}

	async connectTransport(
		channel: string,
		did: string,
		transportId: string,
		dtlsParameters: DtlsParameters,
	): Promise<void> {
		const room = this.requireRoom(channel);

		await room.connectTransport(did, transportId, dtlsParameters);
	}

	async produce(
		channel: string,
		did: string,
		transportId: string,
		options: { kind: MediaKind; rtpParameters: RtpParameters; source: string },
	): Promise<Producer> {
		const room = this.requireRoom(channel);

		return room.produce(did, transportId, options);
	}

	closeProducer(channel: string, did: string, producerId: string): void {
		this.rooms.get(channel)?.closeProducer(did, producerId);
	}

	async consume(
		channel: string,
		did: string,
		transportId: string,
		options: { producerId: string; rtpCapabilities: RtpCapabilities },
	): Promise<Consumer> {
		const room = this.requireRoom(channel);

		return room.consume(did, transportId, options);
	}

	async resume(channel: string, did: string, consumerId: string): Promise<void> {
		const room = this.requireRoom(channel);

		await room.resumeConsumer(did, consumerId);
	}

	async setConsumerPreference(
		channel: string,
		did: string,
		consumerId: string,
		preference: ConsumerPreference,
	): Promise<void> {
		const room = this.requireRoom(channel);

		await room.setConsumerPreference(did, consumerId, preference);
	}

	async moderate(channel: string, did: string, patch: VoicePatch): Promise<void> {
		const room = this.requireRoom(channel);

		await room.setServerState(did, patch);
	}

	async setSelfState(channel: string, did: string, patch: VoicePatch): Promise<void> {
		const room = this.requireRoom(channel);

		await room.setSelfState(did, patch);
	}

	setSpeaking(channel: string, did: string, speaking: boolean): void {
		const room = this.requireRoom(channel);

		room.setSpeaking(did, speaking);
	}

	async leave(channel: string, did: string, reason?: ParticipantLeftReason): Promise<void> {
		const room = this.rooms.get(channel);

		if (!room) {
			return;
		}

		await room.leave(did, reason);
	}

	supersede(channel: string, did: string): void {
		this.rooms.get(channel)?.dropMedia(did);
	}

	async stats(): Promise<VoiceSfuStats> {
		const rooms = [...this.rooms.values()];
		const transports = (await Promise.all(rooms.map((room) => room.transportStats()))).flat();
		const packetLoss = (await Promise.all(rooms.map((room) => room.packetLossStats()))).flat();
		const video = await Promise.all(rooms.map((room) => room.videoStats()));

		return {
			calls: rooms.length,
			participants: rooms.reduce((total, room) => total + room.participantDids.length, 0),
			transports,
			packetLoss,
			video: {
				producers: video.flatMap((sample) => sample.producers),
				consumers: video.flatMap((sample) => sample.consumers),
			},
			workers: (await this.workerPool.usage?.().catch(() => [])) ?? [],
		};
	}

	listParticipants(channel: string): string[] {
		return this.rooms.get(channel)?.participantDids ?? [];
	}

	async close(): Promise<void> {
		if (this.closed) {
			return;
		}

		this.closed = true;

		for (const timer of this.roomGraceTimers.values()) {
			clearTimeout(timer);
		}

		this.roomGraceTimers.clear();

		for (const room of this.rooms.values()) {
			await room.close();
		}

		this.rooms.clear();
		this.presence.clear();
		this.moderation.clear();
		this.restrictions.clear();

		await this.workerPool.close();
	}

	private async getOrCreateRoom(channel: string): Promise<VoiceRoom> {
		if (this.closed) {
			throw new Error("voice sfu is closed");
		}

		const existing = this.rooms.get(channel);

		if (existing) {
			this.cancelGraceTimer(channel);

			return existing;
		}

		const pending = this.roomCreations.get(channel);

		if (pending) {
			return pending;
		}

		const creation = this.createRoom(channel).finally(() => {
			this.roomCreations.delete(channel);
		});

		this.roomCreations.set(channel, creation);

		return creation;
	}

	private async createRoom(channel: string): Promise<VoiceRoom> {
		const pooled = await this.workerPool.createRouter({ mediaCodecs: mediaCodecs() });
		const router = pooled.router;

		const room = await VoiceRoom.create(router, channel, {
			webRtcTransportOptions: this.transportOptions(pooled),
			...(pooled.worker === undefined ? {} : { worker: pooled.worker }),
			extraRouter: async (busyWorkers) => {
				const extra = await this.workerPool.createRouter(
					{ mediaCodecs: mediaCodecs() },
					{ avoid: busyWorkers },
				);

				return {
					router: extra.router,
					webRtcTransportOptions: this.transportOptions(extra),
					...(extra.worker === undefined ? {} : { worker: extra.worker }),
				};
			},
			participantsPerRouter: this.config.participantsPerWorker,
			maxRouters: this.workerPool.size ?? 1,
			speakingDebounceMs: this.config.speakingDebounceMs,
			moderation: this.moderationFor(channel),
			restrictions: this.restrictionsFor(channel),
		});

		if (this.closed) {
			await room.close();

			throw new Error("voice sfu is closed");
		}

		this.rooms.set(channel, room);
		this.wireRoomEvents(channel, room);

		room.on("router-lost", () => {
			void this.discardRoom(channel, room).catch((error: unknown) =>
				this.emit("room-close-failed", { channel, error }),
			);
		});

		router.on("workerclose", () => {
			void this.discardRoom(channel, room).catch((error: unknown) =>
				this.emit("room-close-failed", { channel, error }),
			);
		});

		this.emit("room-created", { channel });

		return room;
	}

	private async discardRoom(channel: string, room: VoiceRoom): Promise<void> {
		if (this.rooms.get(channel) !== room) {
			return;
		}

		this.rooms.delete(channel);
		this.cancelGraceTimer(channel);
		await room.close();
		this.emit("room-closed", { channel });
	}

	private transportOptions(pooled: PooledRouter): ReturnType<typeof buildWebRtcTransportOptions> {
		return buildWebRtcTransportOptions({
			listenIp: this.config.listenIp,
			initialAvailableOutgoingBitrate: this.config.initialAvailableOutgoingBitrate,
			...(this.config.announcedIp ? { announcedIp: this.config.announcedIp } : {}),
			...(pooled.webRtcServer ? { webRtcServer: pooled.webRtcServer } : {}),
		});
	}

	private moderationFor(channel: string): ModerationStore {
		let store = this.moderation.get(channel);

		if (!store) {
			store = new Map();
			this.moderation.set(channel, store);
		}

		return store;
	}

	private restrictionsFor(channel: string): RestrictionStore {
		let store = this.restrictions.get(channel);

		if (!store) {
			store = new Map();
			this.restrictions.set(channel, store);
		}

		return store;
	}

	private wireRoomEvents(channel: string, room: VoiceRoom): void {
		room.on("participant-joined", ({ did }) => {
			this.emit("participant-joined", { channel, did });
		});

		room.on("participant-left", ({ did, reason }) => {
			this.emit("participant-left", { channel, did, ...(reason ? { reason } : {}) });

			if (this.presence.get(did) === channel) {
				this.presence.delete(did);
			}

			if (!this.closed && this.rooms.get(channel) === room && room.participantCount === 0) {
				this.scheduleGraceTeardown(channel);
			}
		});

		room.on("producer-added", (event) => this.emit("producer-added", { channel, ...event }));
		room.on("producer-removed", (event) => this.emit("producer-removed", { channel, ...event }));
		room.on("codec-unsupported", (event) => this.emit("codec-unsupported", { channel, ...event }));
		room.on("producer-demand", (event) => this.emit("producer-demand", { channel, ...event }));
		room.on("speaking-changed", (event) => this.emit("speaking-changed", { channel, ...event }));

		room.on("voice-state-changed", (event) =>
			this.emit("voice-state-changed", { channel, ...event }),
		);
	}

	private claimPresence(channel: string, did: string): string | null {
		const previousChannel = this.presence.get(did);

		this.presence.set(did, channel);

		return previousChannel && previousChannel !== channel ? previousChannel : null;
	}

	private scheduleGraceTeardown(channel: string): void {
		this.cancelGraceTimer(channel);

		const timer = setTimeout(() => {
			this.roomGraceTimers.delete(channel);

			const room = this.rooms.get(channel);

			if (!room || room.participantCount > 0) {
				return;
			}

			this.rooms.delete(channel);
			this.emit("room-closed", { channel });

			void room
				.close()
				.catch((error: unknown) => this.emit("room-close-failed", { channel, error }));
		}, this.config.roomGraceMs);

		timer.unref?.();
		this.roomGraceTimers.set(channel, timer);
	}

	private cancelGraceTimer(channel: string): void {
		const timer = this.roomGraceTimers.get(channel);

		if (timer) {
			clearTimeout(timer);
			this.roomGraceTimers.delete(channel);
		}
	}

	private requireRoom(channel: string): VoiceRoom {
		const room = this.rooms.get(channel);

		if (!room) {
			throw new Error(`no voice room for channel ${channel}`);
		}

		return room;
	}
}
