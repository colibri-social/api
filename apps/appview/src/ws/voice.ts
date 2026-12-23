import type { Server as HttpServer, IncomingHttpHeaders } from "node:http";
import {
	type ActorAuthz,
	type CategoryScope,
	type ChannelState,
	canConnect,
	canRead,
	toChannelState,
	type VoiceCapabilities,
	voiceCapabilities,
	voicePermissionKeys,
} from "@colibri-social/community";
import { ServiceAuthError } from "@colibri-social/identity";
import { asDid, asSpaceRef, COLLECTIONS, SPACE_TYPES, social } from "@colibri-social/lexicons";
import { parseSpaceRef } from "@colibri-social/space";
import type { VoiceSfu } from "@colibri-social/voice";
import { trace } from "@opentelemetry/api";
import { and, asc, eq, isNull } from "drizzle-orm";
import { type WebSocket, WebSocketServer } from "ws";
import { actorBlocked } from "../blocklist/blocklist.js";
import type { AppContext } from "../context.js";
import { fireAndForget } from "../fire-and-forget.js";
import { record } from "../metrics.js";
import { ActorViews } from "../views/actor.js";
import { CommunityViews } from "../views/community.js";
import { participantStateIn, voiceStateIn } from "../views/voice-state.js";
import type { VoiceCommand } from "../voice-calls.js";
import { bearerToken, selectSubprotocol } from "./auth.js";
import type { ServerFrame } from "./events.js";
import { channelTopic, TopicIndex } from "./topics.js";
import {
	type CallMover,
	candidateOf,
	type Migration,
	moveCall,
	pickTarget,
	type RttResult,
	releaseCalls,
} from "./voice-migration.js";

const POLICY_VIOLATION = 1008;

const tracer = trace.getTracer("colibri-appview");

const VOICE_PATH = "/xrpc/social.colibri.beta.voice.subscribeSignals";
const HEARTBEAT_MS = 30_000;

type Connection = {
	socket: WebSocket;
	did: string;
	channel: string | null;
	capabilities: VoiceCapabilities | null;
	alive: boolean;
	queue: Promise<void>;
};

const clientFrames = {
	join: social.colibri.beta.voice.defs.join,
	leave: social.colibri.beta.voice.defs.leave,
	getRtpCapabilities: social.colibri.beta.voice.defs.getRtpCapabilities,
	createTransport: social.colibri.beta.voice.defs.createTransport,
	connectTransport: social.colibri.beta.voice.defs.connectTransport,
	produce: social.colibri.beta.voice.defs.produce,
	closeProducer: social.colibri.beta.voice.defs.closeProducer,
	consume: social.colibri.beta.voice.defs.consume,
	resumeConsumer: social.colibri.beta.voice.defs.resumeConsumer,
	setConsumerPreference: social.colibri.beta.voice.defs.setConsumerPreference,
	setSelfState: social.colibri.beta.voice.defs.setSelfState,
	setSpeaking: social.colibri.beta.voice.defs.setSpeaking,
	heartbeat: social.colibri.beta.voice.defs.heartbeat,
	rttReport: social.colibri.beta.voice.defs.rttReport,
	moveNow: social.colibri.beta.voice.defs.moveNow,
} as const;

type ClientFrameName = keyof typeof clientFrames;

export type VoiceRoster = {
	isJoined: (channel: string, did: string) => boolean;
	apply: (command: VoiceCommand) => Promise<void>;
	settled: (did: string) => Promise<void>;
};

const frameName = (value: unknown): ClientFrameName | null => {
	if (!value || typeof value !== "object") return null;

	const type = (value as { $type?: unknown }).$type;

	if (typeof type !== "string") return null;

	const suffix = type.startsWith("social.colibri.beta.voice.defs#")
		? type.slice(type.indexOf("#") + 1)
		: null;

	return suffix && suffix in clientFrames ? (suffix as ClientFrameName) : null;
};

const toInternalSource = (source: string): string => {
	return source === "microphone" ? "mic" : source;
};

const toWireSource = (source: string): string => {
	return source === "mic" ? "microphone" : source;
};

const SHARING_SOURCES: ReadonlySet<string> = new Set(["camera", "screen"]);

const callCapabilities = (
	authz: ActorAuthz,
	channel: ChannelState,
	throughGrant: boolean,
): VoiceCapabilities => {
	const capabilities = voiceCapabilities(authz, channel, { admitted: throughGrant });

	return throughGrant ? { ...capabilities, chat: false } : capabilities;
};

const sameCapabilities = (left: VoiceCapabilities, right: VoiceCapabilities): boolean => {
	return (
		left.speak === right.speak &&
		left.listen === right.listen &&
		left.camera === right.camera &&
		left.screenshare === right.screenshare &&
		left.chat === right.chat
	);
};

const restrictionOf = (capabilities: VoiceCapabilities) => {
	return { muted: !capabilities.speak, deafened: !capabilities.listen };
};

const producerAllowed = (
	capabilities: VoiceCapabilities,
	kind: string,
	source: string,
): boolean => {
	if (source === "mic") return kind !== "audio" || capabilities.speak;
	if (source === "camera") return capabilities.camera;
	if (source === "screen") return capabilities.screenshare;

	return true;
};

const refusedProducerMessage = (source: string): string => {
	if (source === "camera") return "you lack the voice.camera permission in this channel";
	if (source === "screen") return "you lack the voice.screenshare permission in this channel";

	return "you lack the voice.speak permission in this channel";
};

const messageOf = (cause: unknown): string => {
	return cause instanceof Error ? cause.message : "the sfu rejected this request";
};

export class VoiceServer {
	private readonly wss = new WebSocketServer({
		noServer: true,
		handleProtocols: (protocols) => selectSubprotocol(protocols),
	});
	private readonly topics = new TopicIndex<Connection>();
	private readonly connections = new Set<Connection>();
	private readonly migrations = new Map<string, Migration>();
	private readonly persisting = new Map<string, Promise<void>>();
	private readonly moderationSaves = new Map<string, Promise<void>>();
	private heartbeat: NodeJS.Timeout | null = null;
	private readonly stopWatchingAuthz: () => void;
	private readonly communities: CommunityViews;

	constructor(private readonly ctx: AppContext) {
		this.communities = new CommunityViews(ctx, new ActorViews(ctx));

		if (ctx.voice) this.wireVoiceEvents(ctx.voice);

		this.stopWatchingAuthz = ctx.authzChanges.subscribe((change) => {
			if (change.collection === COLLECTIONS.label) return;

			void this.revalidate(change.community).catch((error: unknown) => {
				ctx.log.warn(
					{ community: change.community, reason: error instanceof Error ? error.message : error },
					"voice.revalidate.failed",
				);
			});
		});
	}

	get connectionCount(): number {
		return this.connections.size;
	}

	isJoined(channel: string, did: string): boolean {
		return this.joined(channel, did).length > 0;
	}

	settled(did: string): Promise<void> {
		return this.persisting.get(did) ?? Promise.resolve();
	}

	async apply(command: VoiceCommand): Promise<void> {
		const voice = this.ctx.voice;

		if (!voice) {
			return;
		}

		if (command.supersede) {
			for (const connection of this.joined(command.channel, command.subject)) {
				this.detach(connection, "superseded");
			}

			await voice.leave(command.channel, command.subject);

			return;
		}

		const carriesMedia = voice.presenceOf(command.subject) === command.channel;

		if (carriesMedia && (command.muted !== undefined || command.deafened !== undefined)) {
			await voice.moderate(command.channel, command.subject, {
				...(command.muted === undefined ? {} : { muted: command.muted }),
				...(command.deafened === undefined ? {} : { deafened: command.deafened }),
			});
		}

		if (command.disconnect) {
			await this.disconnect(command.channel, command.subject);
		} else if (command.moveTo) {
			await this.move(command.channel, command.subject, command.moveTo);
		}
	}

	async beginMigration(deadline: Date): Promise<void> {
		const voice = this.ctx.voice;

		if (!voice) {
			return;
		}

		const channels = voice.channels.filter((channel) => voice.listParticipants(channel).length > 0);

		if (channels.length === 0) {
			return;
		}

		const candidates = (await this.ctx.voiceCalls.candidates()).map(candidateOf);

		if (candidates.length === 0) {
			this.ctx.log.warn({ calls: channels.length }, "voice.migrationNoCandidates");

			return;
		}

		const noticeMs = Math.min(
			this.ctx.config.VOICE_MIGRATION_NOTICE_SECONDS * 1_000,
			Math.max(0, deadline.getTime() - Date.now()),
		);

		const at = new Date(Date.now() + noticeMs);

		for (const channel of channels) {
			this.startMigration(channel, candidates, at);
		}

		this.ctx.log.info(
			{ calls: channels.length, candidates: candidates.length, at: at.toISOString() },
			"voice.migrationProposed",
		);
	}

	async disconnect(channel: string, did: string): Promise<void> {
		for (const connection of this.joined(channel, did)) this.detach(connection, "moderator");

		await this.ctx.voice?.leave(channel, did);
	}

	async move(channel: string, did: string, destination: string): Promise<void> {
		const connections = this.joined(channel, did);

		const placement =
			connections.length > 0 ? await this.destinationPlacement(did, destination) : null;

		for (const connection of connections) {
			this.send(connection, {
				$type: "social.colibri.beta.voice.defs#moved",
				channel: destination,
				...(placement ? { view: placement.view } : {}),
				...(placement?.after ? { after: placement.after } : {}),
			});

			this.forgetChannel(connection);
		}

		await this.ctx.voice?.leave(channel, did);
	}

	private async destinationPlacement(did: string, destination: string) {
		try {
			const state = await this.communities.channelState(destination);

			if (!state) {
				return null;
			}

			const authz = await this.ctx.loader.authz(parseSpaceRef(destination).authority, did);

			return {
				view: this.communities.channel(state.row, authz, state.scope),
				after: await this.readableBefore(state.row, authz, state.scope.category),
			};
		} catch (error) {
			this.ctx.log.warn(
				{ did, channel: destination, code: "MoveViewFailed", reason: messageOf(error) },
				"voice.moveViewFailed",
			);

			return null;
		}
	}

	private async readableBefore(
		destination: { community: string; skey: string; category: string | null },
		authz: ActorAuthz,
		category: CategoryScope | null,
	): Promise<string | null> {
		const { db, tables } = this.ctx.database;

		const siblings = await db
			.select()
			.from(tables.channels)
			.where(
				and(
					eq(tables.channels.community, destination.community),
					destination.category
						? eq(tables.channels.category, destination.category)
						: isNull(tables.channels.category),
				),
			)
			.orderBy(asc(tables.channels.position));

		const bySkey = new Map(siblings.map((row) => [row.skey, row]));

		const order = destination.category
			? await this.categoryOrder(destination.community, destination.category)
			: siblings.map((row) => row.skey);

		const index = order.indexOf(destination.skey);

		for (const skey of order.slice(0, Math.max(0, index)).reverse()) {
			const row = bySkey.get(skey);

			if (row && canRead(authz, toChannelState(row, category))) {
				return row.space;
			}
		}

		return null;
	}

	private async categoryOrder(community: string, category: string): Promise<string[]> {
		const { db, tables } = this.ctx.database;

		const [row] = await db
			.select({ channelOrder: tables.categories.channelOrder })
			.from(tables.categories)
			.where(and(eq(tables.categories.community, community), eq(tables.categories.rkey, category)))
			.limit(1);

		return row?.channelOrder ?? [];
	}

	async revalidate(community: string): Promise<void> {
		const affected = [...this.connections].filter(
			(connection) =>
				connection.channel && parseSpaceRef(connection.channel).authority === community,
		);

		if (affected.length === 0) return;

		const channels = new Map<string, ChannelState | null>();
		const rights = new Map<string, ActorAuthz>();

		for (const connection of affected) {
			const space = connection.channel;

			if (!space) continue;

			if (!channels.has(space)) channels.set(space, await this.ctx.loader.channel(space));

			const channel = channels.get(space) ?? null;

			if (!rights.has(connection.did)) {
				rights.set(connection.did, await this.ctx.loader.authz(community, connection.did));
			}

			const authz = rights.get(connection.did);
			const connects = !!channel && !!authz && canConnect(authz, channel);

			const throughGrant =
				!!channel &&
				!!authz &&
				!connects &&
				(await this.ctx.voiceCalls.hasMoveGrant(connection.did, space));

			if (!channel || !authz || (!connects && !throughGrant)) {
				this.detach(connection, channel ? "forbidden" : "channelGone");
				await this.ctx.voice?.leave(space, connection.did);

				continue;
			}

			await this.refreshCapabilities(
				connection,
				space,
				callCapabilities(authz, channel, throughGrant),
			);
		}
	}

	private async refreshCapabilities(
		connection: Connection,
		space: string,
		capabilities: VoiceCapabilities,
	): Promise<void> {
		const voice = this.ctx.voice;
		const previous = connection.capabilities;

		if (!voice || connection.channel !== space) {
			return;
		}

		if (previous && sameCapabilities(previous, capabilities)) {
			return;
		}

		connection.capabilities = capabilities;

		if (voice.presenceOf(connection.did) === space) {
			await voice.setRestriction(space, connection.did, restrictionOf(capabilities));

			for (const producer of await voice.listProducers(space)) {
				if (producer.did !== connection.did) continue;
				if (producerAllowed(capabilities, producer.kind, producer.source)) continue;

				voice.closeProducer(space, connection.did, producer.producerId);
			}
		}

		this.send(connection, {
			$type: "social.colibri.beta.voice.defs#permissionsChanged",
			channel: space,
			permissions: voicePermissionKeys(capabilities),
		});
	}

	attach(http: HttpServer): void {
		http.on("upgrade", (request, socket, head) => {
			fireAndForget(this.ctx.log, "voice.upgrade.failed", async () => {
				const url = new URL(request.url ?? "/", "http://localhost");

				if (url.pathname !== VOICE_PATH) return;

				if (!this.ctx.voice) {
					socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
					socket.destroy();

					return;
				}

				const did = await this.authenticate(request.headers, url);

				if (!did) {
					socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
					socket.destroy();

					return;
				}

				this.wss.handleUpgrade(request, socket, head, (ws) => this.accept(ws, did));
			});
		});

		this.heartbeat = setInterval(() => this.reap(), HEARTBEAT_MS);
		this.heartbeat.unref?.();
	}

	async close(): Promise<void> {
		this.stopWatchingAuthz();

		if (this.heartbeat) clearInterval(this.heartbeat);

		for (const migration of this.migrations.values()) {
			if (migration.timer) clearTimeout(migration.timer);
		}

		const moved = await this.releaseHostedCalls();

		this.migrations.clear();

		for (const connection of this.connections) {
			if (connection.channel) {
				this.send(connection, {
					$type: "social.colibri.beta.voice.defs#disconnected",
					reason: moved.has(connection.channel) ? "migrated" : "nodeClosed",
				});
			}

			this.topics.forget(connection);
			connection.socket.close(1001, "shutting down");
		}

		this.connections.clear();
		await new Promise<void>((resolve) => this.wss.close(() => resolve()));
	}

	async disconnectBlocked(): Promise<void> {
		const connected = new Set([...this.connections].map((connection) => connection.did));

		for (const did of connected) {
			if (!(await actorBlocked(this.ctx, did, "socket"))) continue;

			for (const connection of this.connections) {
				if (connection.did === did) connection.socket.close(POLICY_VIOLATION, "PdsBlocked");
			}
		}
	}

	private async authenticate(headers: IncomingHttpHeaders, url: URL): Promise<string | null> {
		const token = bearerToken(headers, url);

		if (!token) return null;

		const caller = await this.ctx.serviceAuth
			.verify(token, "social.colibri.beta.voice.subscribeSignals")
			.catch((error: unknown) => {
				this.ctx.log.warn(
					{
						failure: error instanceof ServiceAuthError ? error.failure : "unknown",
						reason: error instanceof Error ? error.message : String(error),
					},
					"ws.auth.rejected",
				);

				return null;
			});

		return caller?.did ?? null;
	}

	private accept(socket: WebSocket, did: string): void {
		const connection: Connection = {
			socket,
			did,
			channel: null,
			capabilities: null,
			alive: true,
			queue: Promise.resolve(),
		};

		this.connections.add(connection);

		socket.on("pong", () => {
			connection.alive = true;
		});

		socket.on("message", (raw) => this.enqueue(connection, raw.toString()));
		socket.on("close", () => this.dropped(connection));
		socket.on("error", () => socket.close());
	}

	private enqueue(connection: Connection, raw: string): void {
		connection.alive = true;

		connection.queue = connection.queue.then(() =>
			this.receive(connection, raw).catch((cause: unknown) => {
				this.ctx.log.error({ did: connection.did, reason: messageOf(cause) }, "voice.frame.failed");
				this.error(connection, "InternalServerError", messageOf(cause));
			}),
		);
	}

	private dropped(connection: Connection): void {
		this.connections.delete(connection);

		const channel = this.forgetChannel(connection);

		this.topics.forget(connection);

		if (channel) {
			fireAndForget(
				this.ctx.log,
				"voice.leave.failed",
				async () => this.ctx.voice?.leave(channel, connection.did),
				{ did: connection.did, channel },
			);
		}
	}

	private isLive(connection: Connection): boolean {
		return this.connections.has(connection);
	}

	private heldElsewhere(connection: Connection, channel: string): boolean {
		for (const other of this.connections) {
			if (other === connection || other.did !== connection.did) continue;
			if (other.channel === channel) return true;
		}

		return false;
	}

	private forgetChannel(connection: Connection): string | null {
		const channel = connection.channel;

		connection.channel = null;
		connection.capabilities = null;
		this.topics.unsubscribe(connection, this.topics.topicsOf(connection));

		return channel;
	}

	private joined(channel: string, did: string): Connection[] {
		return [...this.topics.subscribersOf(channelTopic(channel))].filter(
			(connection) => connection.did === did,
		);
	}

	private detach(connection: Connection, reason: string): void {
		this.send(connection, {
			$type: "social.colibri.beta.voice.defs#disconnected",
			reason,
		});

		this.forgetChannel(connection);
	}

	private send(connection: Connection, frame: ServerFrame): void {
		if (connection.socket.readyState !== connection.socket.OPEN) return;

		connection.socket.send(JSON.stringify(frame));
	}

	private error(connection: Connection, error: string, message: string): void {
		this.send(connection, {
			$type: "social.colibri.beta.voice.defs#error",
			error,
			message,
		});
	}

	private tell(channel: string, did: string, frame: ServerFrame): void {
		for (const connection of [...this.topics.subscribersOf(channelTopic(channel))]) {
			if (connection.did !== did) continue;

			this.send(connection, frame);
			this.forgetChannel(connection);
		}
	}

	private broadcast(channel: string, frame: ServerFrame, exclude?: string): void {
		for (const connection of this.topics.subscribersOf(channelTopic(channel))) {
			if (exclude && connection.did === exclude) continue;

			this.send(connection, frame);
		}
	}

	private async receive(connection: Connection, raw: string): Promise<void> {
		const voice = this.ctx.voice;

		if (!voice) return;

		let parsed: unknown;

		try {
			parsed = JSON.parse(raw);
		} catch {
			this.error(connection, "InvalidFrame", "frames must be JSON");

			return;
		}

		const name = frameName(parsed);

		if (!name) {
			this.error(connection, "InvalidFrame", "unrecognised frame type");

			return;
		}

		const result = clientFrames[name].safeParse(parsed);

		if (!result.success) {
			this.error(connection, "InvalidFrame", result.message ?? "frame does not match its lexicon");

			return;
		}

		if (name !== "join" && !connection.channel) {
			this.error(connection, "NotJoined", "join a channel before sending this frame");

			return;
		}

		switch (name) {
			case "join":
				await this.handleJoin(connection, voice, result.value as never);

				return;
			case "leave":
				await this.handleLeave(connection, voice);

				return;
			case "heartbeat":
				this.send(connection, { $type: "social.colibri.beta.voice.defs#ack" });

				return;
			case "getRtpCapabilities":
				await this.handleGetRtpCapabilities(connection, voice);

				return;
			case "createTransport":
				await this.handleCreateTransport(connection, voice, result.value as never);

				return;
			case "connectTransport":
				await this.handleConnectTransport(connection, voice, result.value as never);

				return;
			case "produce":
				await this.handleProduce(connection, voice, result.value as never);

				return;
			case "closeProducer":
				this.handleCloseProducer(connection, voice, result.value as never);

				return;
			case "consume":
				await this.handleConsume(connection, voice, result.value as never);

				return;
			case "resumeConsumer":
				await this.handleResumeConsumer(connection, voice, result.value as never);

				return;
			case "setConsumerPreference":
				await this.handleSetConsumerPreference(connection, voice, result.value as never);

				return;
			case "setSelfState":
				await this.handleSetSelfState(connection, voice, result.value as never);

				return;
			case "setSpeaking":
				this.handleSetSpeaking(connection, voice, result.value as never);

				return;
			case "rttReport":
				this.handleRttReport(connection, result.value as never);

				return;
			case "moveNow":
				await this.handleMoveNow(connection);

				return;
			default:
				return;
		}
	}

	private async handleJoin(
		connection: Connection,
		voice: VoiceSfu,
		frame: { channel: string },
	): Promise<void> {
		const state = await this.ctx.loader.channel(frame.channel);

		if (!state) {
			this.error(connection, "ChannelNotFound", `no channel matches ${frame.channel}`);

			return;
		}

		const parsed = parseSpaceRef(frame.channel);

		if (parsed.spaceType !== SPACE_TYPES.channelVoice) {
			this.error(connection, "NotVoiceChannel", `${frame.channel} is not a voice channel`);

			return;
		}

		const authz = await this.ctx.loader.authz(parsed.authority, connection.did);
		const connects = canConnect(authz, state);

		const throughGrant =
			!connects && (await this.ctx.voiceCalls.hasMoveGrant(connection.did, frame.channel));

		if (!connects && !throughGrant) {
			this.error(connection, "Forbidden", "you cannot speak in this channel");

			return;
		}

		const capabilities = callCapabilities(authz, state, throughGrant);

		const claim = await this.ctx.voiceCalls.claim(frame.channel, {
			acceptNew: !this.ctx.drain.draining,
		});

		if (claim.kind === "elsewhere") {
			this.send(connection, {
				$type: "social.colibri.beta.voice.defs#callElsewhere",
				nodeId: claim.node.id,
				signalingUrl: candidateOf(claim.node).signalingUrl,
				channel: frame.channel,
			});

			return;
		}

		await this.ctx.voiceCalls.revokeOtherMoveGrants(connection.did, frame.channel);

		voice.setModeration(
			frame.channel,
			connection.did,
			await this.ctx.voiceCalls.moderationOf(parsed.authority, connection.did),
		);

		await voice.setRestriction(frame.channel, connection.did, restrictionOf(capabilities));

		const elsewhere = await this.ctx.voiceCalls.participant(connection.did);

		if (elsewhere && elsewhere.nodeId !== this.ctx.nodeId && elsewhere.channel !== frame.channel) {
			this.ctx.announce.voiceCommand(elsewhere.nodeId, {
				channel: elsewhere.channel,
				subject: connection.did,
				supersede: true,
			});
		}

		if (!this.isLive(connection)) return;

		await this.supersedeOtherSessions(connection, voice, frame.channel);

		const previous = this.forgetChannel(connection);

		if (previous) await voice.leave(previous, connection.did);

		if (!this.isLive(connection)) return;

		connection.channel = frame.channel;
		connection.capabilities = capabilities;
		this.topics.subscribe(connection, [channelTopic(frame.channel)]);

		const joinStarted = performance.now();

		await tracer.startActiveSpan(
			"voice.join",
			{ attributes: { "voice.channel": frame.channel } },
			async (span) => {
				try {
					await voice.join(frame.channel, connection.did);
				} finally {
					span.end();
				}
			},
		);

		record("voiceJoinDuration", (performance.now() - joinStarted) / 1000);

		if (!this.isLive(connection) || connection.channel !== frame.channel) {
			if (!this.heldElsewhere(connection, frame.channel)) {
				await voice.leave(frame.channel, connection.did);
			}

			return;
		}

		this.send(connection, {
			$type: "social.colibri.beta.voice.defs#joined",
			channel: frame.channel,
			nodeId: this.ctx.nodeId,
			...(this.ctx.config.NODE_REGION ? { region: this.ctx.config.NODE_REGION } : {}),
			permissions: voicePermissionKeys(capabilities),
		});

		for (const did of voice.listParticipants(frame.channel)) {
			if (did === connection.did) continue;

			this.send(connection, { $type: "social.colibri.beta.voice.defs#peerJoined", did });

			const state = voice.getVoiceState(frame.channel, did);

			this.send(connection, {
				$type: "social.colibri.beta.voice.defs#moderationChanged",
				did,
				muted: state.muted,
				deafened: state.deafened,
				serverMuted: state.serverMuted,
				serverDeafened: state.serverDeafened,
			});
		}

		const producers = await voice.listProducers(frame.channel);

		for (const producer of producers) {
			if (producer.did === connection.did) continue;

			this.send(connection, {
				$type: "social.colibri.beta.voice.defs#producerInfo",
				producerId: producer.producerId,
				did: producer.did,
				kind: producer.kind,
				paused: producer.paused,
				source: toWireSource(producer.source),
			});
		}

		const migration = this.migrations.get(frame.channel);

		if (migration && !migration.target) {
			this.send(connection, this.proposalFrame(migration));
		}
	}

	private proposalFrame(migration: Migration): ServerFrame {
		return {
			$type: "social.colibri.beta.voice.defs#migrationProposal",
			candidates: migration.candidates,
			deadline: migration.deadline.toISOString(),
		};
	}

	private startMigration(channel: string, candidates: Migration["candidates"], at: Date): void {
		if (this.migrations.has(channel)) {
			return;
		}

		const migration: Migration = {
			candidates,
			deadline: at,
			reports: new Map(),
			timer: null,
			target: null,
		};

		migration.timer = setTimeout(
			() => {
				void this.finishMigration(channel, false).catch((error: unknown) =>
					this.ctx.log.error({ channel, err: error }, "voice.migrationFailed"),
				);
			},
			Math.max(0, at.getTime() - Date.now()),
		);

		migration.timer.unref?.();
		this.migrations.set(channel, migration);
		this.broadcast(channel, this.proposalFrame(migration));
	}

	private async finishMigration(channel: string, now: boolean): Promise<void> {
		const migration = this.migrations.get(channel);

		if (!migration || migration.target) {
			return;
		}

		if (migration.timer) {
			clearTimeout(migration.timer);
			migration.timer = null;
		}

		const target = pickTarget(migration.candidates, migration.reports);

		if (!target) {
			return;
		}

		migration.target = target;

		this.ctx.log.info(
			{ channel, target: target.nodeId, reports: migration.reports.size, now },
			"voice.migrating",
		);

		await moveCall(this.mover(), channel, target, now);
	}

	private mover(): CallMover {
		return {
			voiceCalls: this.ctx.voiceCalls,
			broadcast: (channel, frame) => this.broadcast(channel, frame),
			log: this.ctx.log,
		};
	}

	private async releaseHostedCalls(): Promise<ReadonlySet<string>> {
		const voice = this.ctx.voice;

		if (!voice) {
			return new Set();
		}

		const channels = voice.channels.filter((channel) => voice.listParticipants(channel).length > 0);

		return releaseCalls(this.mover(), channels, this.migrations).catch((error: unknown) => {
			this.ctx.log.error({ err: error }, "voice.releaseFailed");

			return new Set<string>();
		});
	}

	private handleRttReport(connection: Connection, frame: { results: RttResult[] }): void {
		if (!connection.channel) return;

		const migration = this.migrations.get(connection.channel);

		if (!migration || migration.target) {
			this.ack(connection);

			return;
		}

		migration.reports.set(connection.did, frame.results);
		this.ack(connection);
	}

	private async handleMoveNow(connection: Connection): Promise<void> {
		if (!connection.channel) return;

		if (!this.migrations.has(connection.channel)) {
			this.error(connection, "NoMigration", "this call is not moving");

			return;
		}

		this.ack(connection);
		await this.finishMigration(connection.channel, true);
	}

	private async supersedeOtherSessions(
		connection: Connection,
		voice: VoiceSfu,
		channel: string,
	): Promise<void> {
		for (const other of [...this.connections]) {
			if (other === connection || other.did !== connection.did) continue;

			const heldChannel = other.channel;

			this.detach(other, "superseded");

			if (!heldChannel) continue;

			if (heldChannel === channel) {
				voice.supersede(heldChannel, connection.did);
			} else {
				await voice.leave(heldChannel, connection.did);
			}
		}
	}

	private async handleLeave(connection: Connection, voice: VoiceSfu): Promise<void> {
		const channel = this.forgetChannel(connection);

		if (channel) await voice.leave(channel, connection.did);
	}

	private async handleGetRtpCapabilities(connection: Connection, voice: VoiceSfu): Promise<void> {
		if (!connection.channel) return;

		const payload = await voice.rtpCapabilities(connection.channel);

		this.send(connection, { $type: "social.colibri.beta.voice.defs#rtpCapabilities", payload });
	}

	private async handleCreateTransport(
		connection: Connection,
		voice: VoiceSfu,
		frame: { direction: string },
	): Promise<void> {
		if (!connection.channel) return;

		if (frame.direction !== "send" && frame.direction !== "recv") {
			this.error(connection, "InvalidFrame", "direction must be send or recv");

			return;
		}

		try {
			const channel = connection.channel;
			const direction = frame.direction;

			const transport = await tracer.startActiveSpan(
				"voice.createTransport",
				{ attributes: { "voice.channel": channel, "voice.direction": direction } },
				async (span) => {
					try {
						return await voice.createTransport(channel, connection.did, direction);
					} finally {
						span.end();
					}
				},
			);

			const iceServers = [...(await this.ctx.turn.iceServers()), ...voice.iceServers];

			this.send(connection, {
				$type: "social.colibri.beta.voice.defs#transportOptions",
				id: transport.id,
				iceParameters: transport.iceParameters,
				iceCandidates: transport.iceCandidates,
				dtlsParameters: transport.dtlsParameters,
				direction: frame.direction,
				...(iceServers.length > 0 ? { iceServers } : {}),
			});
		} catch (cause) {
			this.error(connection, "NotFound", messageOf(cause));
		}
	}

	private ack(connection: Connection): void {
		this.send(connection, { $type: "social.colibri.beta.voice.defs#ack" });
	}

	private async handleConnectTransport(
		connection: Connection,
		voice: VoiceSfu,
		frame: { transportId: string; dtlsParameters: unknown },
	): Promise<void> {
		if (!connection.channel) {
			this.error(connection, "NotJoined", "join a channel before connecting a transport");

			return;
		}

		try {
			await voice.connectTransport(
				connection.channel,
				connection.did,
				frame.transportId,
				frame.dtlsParameters as never,
			);

			this.ack(connection);
		} catch (cause) {
			this.error(connection, "NotFound", messageOf(cause));
		}
	}

	private async handleProduce(
		connection: Connection,
		voice: VoiceSfu,
		frame: { transportId: string; kind: string; rtpParameters: unknown; source: string },
	): Promise<void> {
		if (!connection.channel) return;

		const kind = frame.kind === "audio" || frame.kind === "video" ? frame.kind : null;

		if (!kind) {
			this.error(connection, "InvalidFrame", "kind must be audio or video");

			return;
		}

		const source = toInternalSource(frame.source);
		const capabilities = connection.capabilities;

		if (capabilities && !producerAllowed(capabilities, kind, source)) {
			this.error(connection, "Forbidden", refusedProducerMessage(source));

			return;
		}

		if (kind === "audio" && voice.moderationOf(connection.channel, connection.did).serverMuted) {
			this.error(connection, "Forbidden", "you are server-muted");

			return;
		}

		try {
			const producer = await voice.produce(connection.channel, connection.did, frame.transportId, {
				kind,
				rtpParameters: frame.rtpParameters as never,
				source,
			});

			this.send(connection, {
				$type: "social.colibri.beta.voice.defs#producerInfo",
				producerId: producer.id,
				did: connection.did,
				kind: producer.kind,
				paused: producer.paused,
				source: frame.source,
			});
		} catch (cause) {
			this.error(connection, "NotFound", messageOf(cause));
		}
	}

	private handleCloseProducer(
		connection: Connection,
		voice: VoiceSfu,
		frame: { producerId: string },
	): void {
		if (!connection.channel) {
			this.error(connection, "NotJoined", "join a channel before closing a producer");

			return;
		}

		voice.closeProducer(connection.channel, connection.did, frame.producerId);
		this.ack(connection);
	}

	private async handleConsume(
		connection: Connection,
		voice: VoiceSfu,
		frame: { transportId: string; producerId: string; rtpCapabilities: unknown },
	): Promise<void> {
		if (!connection.channel) return;

		try {
			const consumer = await voice.consume(connection.channel, connection.did, frame.transportId, {
				producerId: frame.producerId,
				rtpCapabilities: frame.rtpCapabilities as never,
			});

			this.send(connection, {
				$type: "social.colibri.beta.voice.defs#consumerOptions",
				id: consumer.id,
				producerId: consumer.producerId,
				kind: consumer.kind,
				rtpParameters: consumer.rtpParameters,
			});
		} catch (cause) {
			this.error(connection, "NotFound", messageOf(cause));
		}
	}

	private async handleResumeConsumer(
		connection: Connection,
		voice: VoiceSfu,
		frame: { consumerId: string },
	): Promise<void> {
		if (!connection.channel) {
			this.error(connection, "NotJoined", "join a channel before resuming a consumer");

			return;
		}

		try {
			await voice.resume(connection.channel, connection.did, frame.consumerId);
			this.ack(connection);
		} catch (cause) {
			this.error(connection, "NotFound", messageOf(cause));
		}
	}

	private async handleSetConsumerPreference(
		connection: Connection,
		voice: VoiceSfu,
		frame: { consumerId: string; spatialLayer: number; temporalLayer?: number; paused: boolean },
	): Promise<void> {
		if (!connection.channel) {
			this.error(connection, "NotJoined", "join a channel before setting a consumer preference");

			return;
		}

		try {
			await voice.setConsumerPreference(connection.channel, connection.did, frame.consumerId, {
				spatialLayer: frame.spatialLayer,
				...(frame.temporalLayer === undefined ? {} : { temporalLayer: frame.temporalLayer }),
				paused: frame.paused,
			});

			this.ack(connection);
		} catch (cause) {
			this.error(connection, "NotFound", messageOf(cause));
		}
	}

	private async handleSetSelfState(
		connection: Connection,
		voice: VoiceSfu,
		frame: { muted?: boolean; deafened?: boolean },
	): Promise<void> {
		if (!connection.channel) {
			this.error(connection, "NotJoined", "join a channel before setting your own state");

			return;
		}

		if (frame.muted !== undefined || frame.deafened !== undefined) {
			await voice.setSelfState(connection.channel, connection.did, {
				...(frame.muted === undefined ? {} : { muted: frame.muted }),
				...(frame.deafened === undefined ? {} : { deafened: frame.deafened }),
			});
		}

		this.ack(connection);
	}

	private handleSetSpeaking(
		connection: Connection,
		voice: VoiceSfu,
		frame: { speaking: boolean },
	): void {
		if (!connection.channel) return;

		try {
			voice.setSpeaking(connection.channel, connection.did, frame.speaking);
		} catch (cause) {
			this.ctx.log.warn({ did: connection.did, reason: messageOf(cause) }, "voice.speaking.failed");
		}
	}

	private wireVoiceEvents(voice: VoiceSfu): void {
		voice.on("participant-joined", ({ channel, did }) => {
			this.broadcast(channel, { $type: "social.colibri.beta.voice.defs#peerJoined", did }, did);
			this.announce(channel, did, "join", voiceStateIn(voice, channel, did));
			this.persist(voice, channel, did);
		});

		voice.on("participant-left", ({ channel, did, reason }) => {
			this.broadcast(channel, { $type: "social.colibri.beta.voice.defs#peerLeft", did }, did);

			if (reason) {
				this.tell(channel, did, {
					$type: "social.colibri.beta.voice.defs#disconnected",
					reason,
				});
			}

			if (this.migrations.get(channel)?.target) {
				this.announceLeaveUnlessMoved(channel, did);
			} else {
				this.announce(channel, did, "leave");
				this.queuePersist(did, () => this.ctx.voiceCalls.revokeMoveGrant(did, channel));
			}

			this.queuePersist(did, () => this.ctx.voiceCalls.left(did, channel));
		});

		voice.on("room-closed", ({ channel }) => {
			const migration = this.migrations.get(channel);

			if (migration?.timer) clearTimeout(migration.timer);

			this.migrations.delete(channel);

			fireAndForget(
				this.ctx.log,
				"voice.callEndFailed",
				async () => {
					if (voice.hasRoom(channel)) return;

					await this.ctx.voiceCalls.end(channel);
				},
				{ channel },
			);
		});

		voice.on("producer-added", ({ channel, did, producerId, kind, source, paused }) => {
			this.broadcast(
				channel,
				{
					$type: "social.colibri.beta.voice.defs#producerInfo",
					producerId,
					did,
					kind,
					paused,
					source: toWireSource(source),
				},
				did,
			);

			if (kind === "video") this.announceSharing(voice, channel, did, source);
		});

		voice.on("producer-removed", ({ channel, did, producerId, source }) => {
			this.broadcast(
				channel,
				{ $type: "social.colibri.beta.voice.defs#producerRemoved", producerId, did },
				did,
			);

			this.announceSharing(voice, channel, did, source);
		});

		voice.on("codec-unsupported", ({ channel, did, producerId }) => {
			for (const connection of this.joined(channel, did)) {
				this.send(connection, {
					$type: "social.colibri.beta.voice.defs#codecUnsupported",
					producerId,
				});
			}
		});

		voice.on("producer-demand", ({ channel, did, producerId, maxSpatialLayer }) => {
			for (const connection of this.joined(channel, did)) {
				this.send(connection, {
					$type: "social.colibri.beta.voice.defs#producerDemand",
					producerId,
					maxSpatialLayer,
				});
			}
		});

		voice.on("speaking-changed", ({ channel, did, speaking }) => {
			this.broadcast(channel, {
				$type: "social.colibri.beta.voice.defs#speakingUpdate",
				did,
				speaking,
			});

			this.announceSpeaking(channel, did, speaking);
		});

		voice.on("voice-state-changed", ({ channel, did, muted, deafened, ...server }) => {
			this.broadcast(channel, {
				$type: "social.colibri.beta.voice.defs#moderationChanged",
				did,
				muted,
				deafened,
				serverMuted: server.serverMuted,
				serverDeafened: server.serverDeafened,
			});

			this.announce(channel, did, "update", voiceStateIn(voice, channel, did));
			this.persist(voice, channel, did);

			if (server.origin === "server") {
				const state = voice.moderationOf(channel, did);
				const community = parseSpaceRef(channel).authority;

				this.queueModerationSave(`${community} ${did}`, channel, did, () =>
					this.ctx.voiceCalls.saveModeration(community, did, state),
				);
			}
		});
	}

	private queueModerationSave(
		key: string,
		channel: string,
		did: string,
		write: () => Promise<void>,
	): void {
		const previous = this.moderationSaves.get(key) ?? Promise.resolve();

		const next = previous
			.then(write)
			.catch((error: unknown) =>
				this.ctx.log.error({ channel, did, err: error }, "voice.moderationSaveFailed"),
			);

		this.moderationSaves.set(key, next);

		void next.then(() => {
			if (this.moderationSaves.get(key) === next) this.moderationSaves.delete(key);
		});
	}

	private queuePersist(did: string, write: () => Promise<void>): void {
		const previous = this.persisting.get(did) ?? Promise.resolve();

		const next = previous
			.then(write)
			.catch((error: unknown) => this.ctx.log.warn({ did, err: error }, "voice.persistFailed"));

		this.persisting.set(did, next);

		void next.then(() => {
			if (this.persisting.get(did) === next) this.persisting.delete(did);
		});
	}

	private persist(voice: VoiceSfu, channel: string, did: string): void {
		if (voice.presenceOf(did) !== channel) return;

		const state = participantStateIn(voice, channel, did);

		this.queuePersist(did, () => this.ctx.voiceCalls.joined(did, channel, state));
	}

	private announceLeaveUnlessMoved(channel: string, did: string): void {
		fireAndForget(
			this.ctx.log,
			"voice.leaveAnnounceFailed",
			async () => {
				const row = await this.ctx.voiceCalls.participant(did);

				if (row && row.channel === channel && row.nodeId !== this.ctx.nodeId) return;

				this.announce(channel, did, "leave");
			},
			{ channel, did },
		);
	}

	private announceSharing(voice: VoiceSfu, channel: string, did: string, source: string): void {
		if (!SHARING_SOURCES.has(source) || voice.presenceOf(did) !== channel) return;

		this.announce(channel, did, "update", voiceStateIn(voice, channel, did));
		this.persist(voice, channel, did);
	}

	private announceSpeaking(channel: string, did: string, speaking: boolean): void {
		this.ctx.announce.toCommunity(parseSpaceRef(channel).authority, {
			$type: "social.colibri.beta.sync.defs#voiceEvent",
			event: "speaking",
			channel: asSpaceRef(channel),
			did: asDid(did),
			speaking,
		});
	}

	private announce(
		channel: string,
		did: string,
		event: "join" | "leave" | "update",
		voice?: social.colibri.beta.actor.defs.VoiceState,
	): void {
		this.ctx.announce.toCommunity(parseSpaceRef(channel).authority, {
			$type: "social.colibri.beta.sync.defs#voiceEvent",
			event,
			channel: asSpaceRef(channel),
			did: asDid(did),
			...(voice ? { voice } : {}),
		});
	}

	private reap(): void {
		for (const connection of this.connections) {
			if (!connection.alive) {
				connection.socket.terminate();

				continue;
			}

			connection.alive = false;
			connection.socket.ping();
		}
	}
}
