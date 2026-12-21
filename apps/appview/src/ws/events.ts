import { randomUUID } from "node:crypto";
import type { Server as HttpServer, IncomingHttpHeaders } from "node:http";
import type { WriteMode } from "@colibri-social/appview-db";
import { decideSpaceAccess, has } from "@colibri-social/community";
import { ServiceAuthError } from "@colibri-social/identity";
import type { Permission } from "@colibri-social/lexicons";
import { COLLECTIONS, isThreadSpaceType, social, spaceTypeOf } from "@colibri-social/lexicons";
import { parseSpaceRef, tryParseSpaceRef } from "@colibri-social/space";
import type { NotifyWriteHint } from "@colibri-social/space-sync";
import { type WebSocket, WebSocketServer } from "ws";
import { backfillActivity } from "../activity.js";
import { channelEvent, communityEvent, threadEvent } from "../announce.js";
import type { AppContext } from "../context.js";
import type { DrainReason } from "../drain.js";
import { fireAndForget } from "../fire-and-forget.js";
import { count } from "../metrics.js";
import { ConnectionPresence, isOnlineState, PresenceTracker } from "../presence.js";
import { rateLimitsFrame } from "../rate-limit-report.js";
import { ActorViews } from "../views/actor.js";
import { type ChannelView, CommunityViews } from "../views/community.js";
import { bearerToken, selectSubprotocol } from "./auth.js";
import {
	bridgeTopic,
	channelTopic,
	communityTopic,
	type Topic,
	TopicIndex,
	userTopic,
} from "./topics.js";

export type ServerFrame = { $type: string } & Record<string, unknown>;

type FrameForViewer = (did: string) => ServerFrame;

export type ChannelFrame = ServerFrame | FrameForViewer;

export type EventServerOptions = {
	isMain?: () => boolean;
	forwardedHintFallbackMs?: number;
};

const EVENTS_PATH = "/xrpc/social.colibri.beta.sync.subscribeEvents";
const HEARTBEAT_MS = 30_000;
const HINT_BUDGET = 20;
const HINT_WINDOW_MS = 10_000;
const FORWARDED_HINT_FALLBACK_MS = 10_000;
const SERVICE_RESTART = 1012;

type HintBudget = {
	count: number;
	windowStartedAt: number;
};

type Connection = {
	id: string;
	socket: WebSocket;
	did: string;
	alive: boolean;
	hints: HintBudget;
	holds: Set<string>;
	grants: Map<string, Set<string>>;
	access: Map<string, string>;
	client: ClientInfo;
};

type ClientInfo = {
	origin: string | null;
	userAgent: string | null;
};

const accessSignature = (view: ChannelView) => {
	return [...(view.viewer.permissions ?? [])].sort().join(",");
};

const clientFrames = {
	subscribe: social.colibri.beta.sync.defs.subscribe,
	unsubscribe: social.colibri.beta.sync.defs.unsubscribe,
	heartbeat: social.colibri.beta.sync.defs.heartbeat,
	typing: social.colibri.beta.sync.defs.typing,
	viewChannel: social.colibri.beta.sync.defs.viewChannel,
	activity: social.colibri.beta.sync.defs.activity,
	wroteTo: social.colibri.beta.sync.defs.wroteTo,
	setPresence: social.colibri.beta.sync.defs.setPresence,
} as const;

type ClientFrameName = keyof typeof clientFrames;

const frameName = (value: unknown): ClientFrameName | null => {
	if (!value || typeof value !== "object") return null;

	const type = (value as { $type?: unknown }).$type;

	if (typeof type !== "string") return null;

	const suffix = type.startsWith("social.colibri.beta.sync.defs#")
		? type.slice(type.indexOf("#") + 1)
		: null;

	return suffix && suffix in clientFrames ? (suffix as ClientFrameName) : null;
};

const firstHeader = (value: string | string[] | undefined): string | null => {
	const first = Array.isArray(value) ? value[0] : value;

	return first ? first.slice(0, 200) : null;
};

const clientInfo = (headers: IncomingHttpHeaders): ClientInfo => {
	return {
		origin: firstHeader(headers.origin),
		userAgent: firstHeader(headers["user-agent"]),
	};
};

const writeStateFrame = (mode: WriteMode): ServerFrame => {
	return { $type: "social.colibri.beta.sync.defs#writeState", mode };
};

export class EventServer {
	private readonly wss = new WebSocketServer({
		noServer: true,
		handleProtocols: (protocols) => selectSubprotocol(protocols),
	});
	private readonly topics = new TopicIndex<Connection>();
	private readonly connections = new Set<Connection>();
	private readonly presence: PresenceTracker;
	private readonly connectionPresence: ConnectionPresence;
	private readonly communities: CommunityViews;
	private readonly stopWatchingAuthz: () => void;
	private readonly forwardedHints = new Map<string, NodeJS.Timeout>();
	private heartbeat: NodeJS.Timeout | null = null;
	private writeMode: WriteMode = "normal";
	private draining = false;
	private shedding = false;

	constructor(
		private readonly ctx: AppContext,
		private readonly options: EventServerOptions = {},
	) {
		this.presence = new PresenceTracker({
			ctx,
			nodeId: ctx.nodeId,
			publish: (did, communities, frame) =>
				ctx.announce.toTopics([userTopic(did), ...communities.map(communityTopic)], frame),
		});

		this.connectionPresence = new ConnectionPresence({ ctx, nodeId: ctx.nodeId });
		this.communities = new CommunityViews(ctx, new ActorViews(ctx));

		this.stopWatchingAuthz = ctx.authzChanges.subscribe((change) => {
			if (change.collection === COLLECTIONS.label) return;

			void this.revalidate(change.community).catch((error: unknown) => {
				ctx.log.warn(
					{ community: change.community, reason: error instanceof Error ? error.message : error },
					"events.revalidate.failed",
				);
			});
		});
	}

	get connectionCount(): number {
		return this.connections.size;
	}

	reconcilePresence(): Promise<number> {
		return this.presence.reconcile();
	}

	announceWriteState(mode: WriteMode): void {
		this.writeMode = mode;

		for (const connection of this.connections) {
			this.send(connection, writeStateFrame(mode));
		}
	}

	announceDrain(deadline: Date, reason?: DrainReason): void {
		const frame: ServerFrame = {
			$type: "social.colibri.beta.sync.defs#drainNotice",
			deadline: deadline.toISOString(),
			...(reason ? { reason } : {}),
		};

		this.draining = true;

		for (const connection of this.connections) {
			this.send(connection, frame);
		}
	}

	shedLoad(until: Date): void {
		const frame: ServerFrame = {
			$type: "social.colibri.beta.sync.defs#drainNotice",
			deadline: until.toISOString(),
		};

		this.shedding = true;

		for (const connection of this.connections) {
			this.send(connection, frame);
		}
	}

	stopShedding(): void {
		this.shedding = false;
	}

	attach(http: HttpServer): void {
		http.on("upgrade", (request, socket, head) => {
			fireAndForget(this.ctx.log, "events.upgrade.failed", async () => {
				const url = new URL(request.url ?? "/", "http://localhost");

				if (url.pathname !== EVENTS_PATH) return;

				if (this.draining || this.shedding) {
					socket.write("HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\n\r\n");
					socket.destroy();

					return;
				}

				const did = await this.authenticate(request.headers, url);

				if (!did) {
					socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
					socket.destroy();

					return;
				}

				const client = clientInfo(request.headers);

				this.wss.handleUpgrade(request, socket, head, (ws) => this.accept(ws, did, client));
			});
		});

		this.heartbeat = setInterval(() => this.reap(), HEARTBEAT_MS);
		this.heartbeat.unref?.();
		this.sweepPresence();
	}

	private sweepPresence(): void {
		fireAndForget(this.ctx.log, "presence.sweep.failed", async () => {
			await this.connectionPresence.touch([...this.connections].map((connection) => connection.id));
			await this.connectionPresence.sweep();
		});
	}

	closeForDrain(): void {
		if (this.connections.size === 0) return;

		const clients = new Map<string, ClientInfo & { count: number }>();

		for (const connection of this.connections) {
			const key = `${connection.client.origin}|${connection.client.userAgent}`;
			const count = (clients.get(key)?.count ?? 0) + 1;

			clients.set(key, { ...connection.client, count });
			connection.socket.close(SERVICE_RESTART, "node draining");
		}

		this.ctx.log.info(
			{ connections: this.connections.size, clients: [...clients.values()] },
			"drain.closingSockets",
		);
	}

	async close(): Promise<void> {
		this.stopWatchingAuthz();

		if (this.heartbeat) clearInterval(this.heartbeat);

		for (const timer of this.forwardedHints.values()) clearTimeout(timer);

		this.forwardedHints.clear();

		for (const connection of this.connections) connection.socket.close(1001, "shutting down");

		this.connections.clear();
		await new Promise<void>((resolve) => this.wss.close(() => resolve()));
	}

	private async authenticate(headers: IncomingHttpHeaders, url: URL): Promise<string | null> {
		const token = bearerToken(headers, url);

		if (!token) return null;

		const caller = await this.ctx.serviceAuth
			.verify(token, "social.colibri.beta.sync.subscribeEvents")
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

	private accept(socket: WebSocket, did: string, client: ClientInfo): void {
		const connection: Connection = {
			id: randomUUID(),
			socket,
			did,
			alive: true,
			hints: { count: 0, windowStartedAt: 0 },
			holds: new Set(),
			grants: new Map(),
			access: new Map(),
			client,
		};

		const first = this.presence.connections(did) === 0;

		this.connections.add(connection);
		this.send(connection, writeStateFrame(this.writeMode));
		this.send(connection, rateLimitsFrame(this.ctx.config));

		this.topics.subscribe(connection, [userTopic(did)]);
		void this.trackPresence(did, "opened", () => this.presence.opened(did));

		void this.trackPresence(did, "opened", () =>
			this.connectionPresence.opened(connection.id, did),
		);

		if (first) {
			void backfillActivity(this.ctx, did).catch((error: unknown) =>
				this.ctx.log.warn({ did, err: error }, "activity.backfillFailed"),
			);
		}

		socket.on("pong", () => {
			connection.alive = true;
		});

		socket.on("message", (raw) => {
			fireAndForget(
				this.ctx.log,
				"events.frame.failed",
				() => this.receive(connection, raw.toString()),
				{ did: connection.did },
			);
		});

		socket.on("close", () => {
			this.topics.forget(connection);
			this.connections.delete(connection);
			void this.trackPresence(did, "closed", () => this.presence.closed(did));
			void this.trackPresence(did, "closed", () => this.connectionPresence.closed(connection.id));
		});

		socket.on("error", () => socket.close());
	}

	private send(connection: Connection, frame: ServerFrame): void {
		if (connection.socket.readyState !== connection.socket.OPEN) return;

		connection.socket.send(JSON.stringify(frame));
		count("eventFrames", { type: frame.$type.split("#")[1] ?? frame.$type });
	}

	private error(connection: Connection, error: string, message: string): void {
		this.send(connection, {
			$type: "social.colibri.beta.sync.defs#error",
			error,
			message,
		});
	}

	private async receive(connection: Connection, raw: string): Promise<void> {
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

		switch (name) {
			case "heartbeat":
				this.send(connection, { $type: "social.colibri.beta.sync.defs#ack" });

				return;
			case "subscribe":
				await this.applySubscription(connection, result.value as never, "subscribe");

				return;
			case "unsubscribe":
				await this.applySubscription(connection, result.value as never, "unsubscribe");

				return;
			case "setPresence":
				await this.applyPresence(connection, result.value as never);

				return;
			case "typing":
				this.applyTyping(connection, result.value as never);

				return;
			case "viewChannel":
				await this.applyViewChannel(connection, result.value as never);

				return;
			case "activity":
				await this.trackPresence(connection.did, "active", () =>
					this.connectionPresence.active(connection.id),
				);

				return;
			case "wroteTo":
				await this.applyWroteTo(connection, result.value as never);

				return;
			default:
				return;
		}
	}

	private async trackPresence(
		did: string,
		transition: "opened" | "closed" | "requested" | "viewing" | "active",
		work: () => Promise<void>,
	): Promise<void> {
		await work().catch((error: unknown) => {
			this.ctx.log.warn(
				{ did, transition, reason: error instanceof Error ? error.message : String(error) },
				"presence.failed",
			);
		});
	}

	private async applyPresence(
		connection: Connection,
		frame: { onlineState?: string },
	): Promise<void> {
		const requested = frame.onlineState;

		if (requested === undefined) return;

		if (!isOnlineState(requested)) {
			this.error(connection, "InvalidFrame", `unknown online state '${requested}'`);

			return;
		}

		await this.trackPresence(connection.did, "requested", () =>
			this.presence.requested(connection.did, requested),
		);
	}

	private applyTyping(connection: Connection, frame: { channel: string }): void {
		if (!this.topics.topicsOf(connection).includes(channelTopic(frame.channel))) return;

		this.ctx.announce.toChannel(
			frame.channel,
			{
				$type: "social.colibri.beta.sync.defs#typingEvent",
				did: connection.did,
				channel: frame.channel,
			},
			connection.did,
		);
	}

	private authorityOf(space: string): string | null {
		try {
			return parseSpaceRef(space).authority;
		} catch {
			return null;
		}
	}

	private async mayHint(connection: Connection, space: string): Promise<boolean> {
		if (this.topics.topicsOf(connection).includes(channelTopic(space))) return true;
		if (this.authorityOf(space) === connection.did) return true;

		return this.mayReadSpace(connection.did, space);
	}

	private withinHintBudget(connection: Connection, now: number): boolean {
		const budget = connection.hints;

		if (now - budget.windowStartedAt >= HINT_WINDOW_MS) {
			budget.windowStartedAt = now;
			budget.count = 0;
		}

		budget.count += 1;

		return budget.count <= HINT_BUDGET;
	}

	private async applyWroteTo(
		connection: Connection,
		frame: { space: string; rev?: string },
	): Promise<void> {
		const notifiedAt = Date.now();

		if (!(await this.mayHint(connection, frame.space))) return;

		if (!this.withinHintBudget(connection, notifiedAt)) {
			this.error(connection, "RateLimited", "too many write hints, slow down");

			return;
		}

		const hint: NotifyWriteHint = {
			trigger: "clientHint",
			notifiedAt,
			...(frame.rev ? { rev: frame.rev } : {}),
		};

		if (this.options.isMain?.() ?? true) {
			this.ctx.sync.notifyWrite(frame.space, connection.did, hint);

			return;
		}

		this.ctx.announce.syncHint(frame.space, connection.did, hint);
		this.syncIfMainMisses(frame.space, connection.did, hint);
	}

	private syncIfMainMisses(space: string, author: string, hint: NotifyWriteHint): void {
		const key = `${space} ${author}`;
		const delay = this.options.forwardedHintFallbackMs ?? FORWARDED_HINT_FALLBACK_MS;

		if (this.forwardedHints.has(key)) return;

		const timer = setTimeout(() => {
			this.forwardedHints.delete(key);
			this.ctx.sync.notifyWrite(space, author, hint);
		}, delay);

		timer.unref?.();
		this.forwardedHints.set(key, timer);
	}

	private async applyViewChannel(
		connection: Connection,
		frame: { channel?: string },
	): Promise<void> {
		const channel = frame.channel ?? null;

		await this.trackPresence(connection.did, "viewing", () =>
			this.connectionPresence.viewing(connection.id, channel),
		);

		if (!channel) return;

		await this.trackPresence(connection.did, "active", () =>
			this.connectionPresence.active(connection.id),
		);
	}

	private async applySubscription(
		connection: Connection,
		frame: { communities?: string[]; channels?: string[] },
		mode: "subscribe" | "unsubscribe",
	): Promise<void> {
		const topics: Topic[] = [];
		const communities: string[] = [];
		const channels: string[] = [];

		if (mode === "unsubscribe") {
			for (const community of frame.communities ?? []) {
				topics.push(communityTopic(community));
				communities.push(community);

				const granted = connection.grants.get(community) ?? new Set<string>();

				connection.grants.delete(community);

				for (const space of granted) {
					if (!this.isWanted(connection, space)) topics.push(channelTopic(space));
				}
			}

			for (const channel of frame.channels ?? []) {
				connection.holds.delete(channel);

				if (this.isWanted(connection, channel)) continue;

				topics.push(channelTopic(channel));
				channels.push(channel);
			}

			this.topics.unsubscribe(connection, topics);
			this.dropIdleBridgeTopics(connection);
		} else {
			for (const community of frame.communities ?? []) {
				const authz = await this.ctx.loader.authz(community, connection.did);

				if (!authz.member && !authz.isOwner) continue;

				topics.push(communityTopic(community));
				communities.push(community);

				const views = await this.communities.channels(community, authz);
				const readable = views.map((view) => view.space as string);

				this.rememberAccess(connection, views);

				const previous = connection.grants.get(community) ?? new Set<string>();

				connection.grants.set(community, new Set(readable));

				const dropped = [...previous].filter((space) => !this.isWanted(connection, space));

				if (dropped.length > 0) this.topics.unsubscribe(connection, dropped.map(channelTopic));

				for (const space of readable) {
					topics.push(channelTopic(space));
					channels.push(space);
				}
			}

			for (const channel of frame.channels ?? []) {
				const access = await this.spaceAccess(connection.did, channel);

				if (!access) continue;

				connection.holds.add(channel);
				topics.push(channelTopic(channel));
				channels.push(channel);

				const community = this.authorityOf(channel);

				if (access === "bridge" && community) topics.push(bridgeTopic(community));
			}

			this.topics.subscribe(connection, topics);
		}

		this.confirmSubscription(connection);
	}

	private isWanted(connection: Connection, space: string): boolean {
		if (connection.holds.has(space)) return true;

		const community = this.authorityOf(space);

		return community !== null && (connection.grants.get(community)?.has(space) ?? false);
	}

	private release(connection: Connection, spaces: readonly string[]): void {
		for (const space of spaces) {
			connection.holds.delete(space);

			const community = this.authorityOf(space);

			if (community) connection.grants.get(community)?.delete(space);
		}

		this.topics.unsubscribe(connection, spaces.map(channelTopic));
	}

	private async mayReadSpace(did: string, space: string): Promise<boolean> {
		return (await this.spaceAccess(did, space)) !== null;
	}

	private async spaceAccess(did: string, space: string): Promise<"member" | "bridge" | null> {
		const parsed = tryParseSpaceRef(space);

		if (!parsed) return null;

		const authz = await this.ctx.loader.authz(parsed.authority, did);
		const states = await this.ctx.loader.spaceStates(parsed.uri, parsed.spaceType);

		const decision = decideSpaceAccess({
			spaceType: parsed.spaceType,
			authz,
			visibility: { profileIsPublic: false },
			channel: states.channel,
			thread: states.thread,
		});

		if (decision.authorized) return "member";

		return (await this.ctx.bridges.mayRead(did, parsed.uri)) ? "bridge" : null;
	}

	private dropIdleBridgeTopics(connection: Connection): void {
		const idle = this.topics
			.topicsOf(connection)
			.filter((topic) => topic.startsWith("bridge:"))
			.filter(
				(topic) => this.channelsHeldIn(connection, topic.slice("bridge:".length)).length === 0,
			);

		if (idle.length > 0) this.topics.unsubscribe(connection, idle);
	}

	private subscribedCommunities(connection: Connection): string[] {
		return this.topics
			.topicsOf(connection)
			.filter((topic) => topic.startsWith("community:"))
			.map((topic) => topic.slice("community:".length));
	}

	private subscribedChannels(connection: Connection): string[] {
		return this.topics
			.topicsOf(connection)
			.filter((topic) => topic.startsWith("channel:"))
			.map((topic) => topic.slice("channel:".length));
	}

	private channelsHeldIn(connection: Connection, community: string): string[] {
		return this.subscribedChannels(connection).filter(
			(space) => this.authorityOf(space) === community,
		);
	}

	private threadsHeldIn(connection: Connection, community: string): string[] {
		return this.channelsHeldIn(connection, community).filter((space) =>
			isThreadSpaceType(spaceTypeOf(space) ?? ""),
		);
	}

	private confirmSubscription(connection: Connection): void {
		this.send(connection, {
			$type: "social.colibri.beta.sync.defs#subscribed",
			communities: this.subscribedCommunities(connection),
			channels: this.subscribedChannels(connection),
		});
	}

	private rememberAccess(connection: Connection, views: readonly ChannelView[]): void {
		for (const view of views) connection.access.set(view.space, accessSignature(view));
	}

	private async revalidateChannelsOnly(community: string): Promise<void> {
		for (const connection of [...this.connections]) {
			if (this.topics.topicsOf(connection).includes(communityTopic(community))) continue;

			const lost: string[] = [];

			for (const space of this.channelsHeldIn(connection, community)) {
				if (!(await this.mayReadSpace(connection.did, space))) lost.push(space);
			}

			if (lost.length === 0) continue;

			for (const space of lost) this.send(connection, channelEvent("delete", community, space));

			this.release(connection, lost);
			this.dropIdleBridgeTopics(connection);
			this.confirmSubscription(connection);
		}
	}

	async revalidate(community: string): Promise<void> {
		await this.revalidateChannelsOnly(community);

		const affected = [...this.topics.subscribersOf(communityTopic(community))];

		if (affected.length === 0) return;

		for (const connection of affected) {
			const authz = await this.ctx.loader.authz(community, connection.did);

			const views =
				authz.member || authz.isOwner ? await this.communities.channels(community, authz) : [];

			const readable = views.map((view) => view.space as string);
			const wanted = new Set(readable);
			const threads = this.threadsHeldIn(connection, community);

			const held = new Set(
				this.channelsHeldIn(connection, community).filter((space) => !threads.includes(space)),
			);

			const gained = readable.filter((space) => !held.has(space));
			const lost = [...held].filter((space) => !wanted.has(space));

			for (const space of threads) {
				if (!(await this.mayReadSpace(connection.did, space))) lost.push(space);
			}

			connection.grants.set(community, wanted);

			for (const view of views) {
				const previous = connection.access.get(view.space);

				if (previous !== undefined && previous !== accessSignature(view)) {
					this.send(connection, channelEvent("update", community, view.space, view));
				}
			}

			for (const space of lost) connection.access.delete(space);

			this.rememberAccess(connection, views);

			if (gained.length === 0 && lost.length === 0) continue;

			for (const space of lost) {
				this.send(
					connection,
					isThreadSpaceType(spaceTypeOf(space) ?? "")
						? threadEvent("delete", community, { space })
						: channelEvent("delete", community, space),
				);
			}

			this.release(connection, lost);
			this.topics.subscribe(connection, gained.map(channelTopic));

			for (const space of gained) {
				this.send(connection, channelEvent("create", community, space));
			}

			this.confirmSubscription(connection);
		}
	}

	channelChanged(community: string, space: string, event: "update" | "delete"): void {
		this.publishToChannel(space, channelEvent(event, community, space));

		if (event !== "delete") return;

		for (const connection of [...this.topics.subscribersOf(channelTopic(space))]) {
			this.release(connection, [space]);
			this.confirmSubscription(connection);
		}
	}

	threadDeleted(space: string): void {
		for (const connection of [...this.topics.subscribersOf(channelTopic(space))]) {
			this.release(connection, [space]);
			this.confirmSubscription(connection);
		}
	}

	communityDeleted(community: string): void {
		const frame = communityEvent("delete", community);
		const topic = communityTopic(community);

		for (const connection of [...this.connections]) {
			const channels = this.channelsHeldIn(connection, community);
			const held = this.topics.topicsOf(connection).includes(topic);

			if (!held && channels.length === 0) continue;

			this.send(connection, frame);
			connection.grants.delete(community);
			this.release(connection, channels);
			this.topics.unsubscribe(connection, [topic]);
			this.confirmSubscription(connection);
		}
	}

	publishTo(topics: readonly Topic[], frame: ServerFrame): void {
		const payload = JSON.stringify(frame);
		const seen = new Set<Connection>();

		for (const topic of topics) {
			for (const connection of this.topics.subscribersOf(topic)) {
				if (seen.has(connection)) continue;

				seen.add(connection);

				if (connection.socket.readyState === connection.socket.OPEN) {
					connection.socket.send(payload);
				}
			}
		}
	}

	publish(topic: Topic, frame: ServerFrame): void {
		const payload = JSON.stringify(frame);

		for (const connection of this.topics.subscribersOf(topic)) {
			if (connection.socket.readyState === connection.socket.OPEN) connection.socket.send(payload);
		}
	}

	publishToCommunity(community: string, frame: ServerFrame): void {
		this.publish(communityTopic(community), frame);
	}

	async publishToCommunityPermission(
		community: string,
		permission: Permission,
		frame: ServerFrame,
	): Promise<void> {
		const subscribers = [...this.topics.subscribersOf(communityTopic(community))];

		if (subscribers.length === 0) return;

		const payload = JSON.stringify(frame);
		const allowed = new Map<string, boolean>();

		for (const connection of subscribers) {
			if (connection.socket.readyState !== connection.socket.OPEN) continue;

			let permitted = allowed.get(connection.did);

			if (permitted === undefined) {
				const authz = await this.ctx.loader.authz(community, connection.did);

				permitted = has(authz, permission);
				allowed.set(connection.did, permitted);
			}

			if (permitted) connection.socket.send(payload);
		}
	}

	async publishToCommunityViewers(
		community: string,
		build: (did: string) => Promise<ServerFrame | null>,
	): Promise<void> {
		const subscribers = [...this.topics.subscribersOf(communityTopic(community))];

		if (subscribers.length === 0) return;

		const payloads = new Map<string, string | null>();

		for (const connection of subscribers) {
			if (connection.socket.readyState !== connection.socket.OPEN) continue;

			if (!payloads.has(connection.did)) {
				const frame = await build(connection.did);

				payloads.set(connection.did, frame ? JSON.stringify(frame) : null);
			}

			const payload = payloads.get(connection.did);

			if (payload) connection.socket.send(payload);
		}
	}

	async publishToBridges(
		community: string,
		build: (did: string) => Promise<ServerFrame | null>,
	): Promise<void> {
		const payloads = new Map<string, string | null>();

		for (const connection of [...this.topics.subscribersOf(bridgeTopic(community))]) {
			if (connection.socket.readyState !== connection.socket.OPEN) continue;

			if (!payloads.has(connection.did)) {
				const frame = await build(connection.did);

				payloads.set(connection.did, frame ? JSON.stringify(frame) : null);
			}

			const payload = payloads.get(connection.did);

			if (payload) connection.socket.send(payload);
		}
	}

	publishToChannel(space: string, frame: ChannelFrame, except?: string): void {
		const shared = typeof frame === "function" ? null : JSON.stringify(frame);

		for (const connection of this.topics.subscribersOf(channelTopic(space))) {
			if (except !== undefined && connection.did === except) continue;
			if (connection.socket.readyState !== connection.socket.OPEN) continue;

			connection.socket.send(shared ?? JSON.stringify((frame as FrameForViewer)(connection.did)));
		}
	}

	publishToUser(did: string, frame: ServerFrame): void {
		this.publish(userTopic(did), frame);
	}

	private reap(): void {
		this.sweepPresence();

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
