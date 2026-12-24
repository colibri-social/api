import { randomUUID } from "node:crypto";
import type { Server as HttpServer, IncomingHttpHeaders } from "node:http";
import type { WriteMode } from "@colibri-social/appview-db";
import { ServiceAuthError } from "@colibri-social/identity";
import { COLLECTIONS } from "@colibri-social/lexicons";
import { type WebSocket, WebSocketServer } from "ws";
import { backfillActivity } from "../activity.js";
import { channelEvent } from "../announce.js";
import { actorBlocked } from "../blocklist/blocklist.js";
import type { AppContext } from "../context.js";
import type { DrainReason } from "../drain.js";
import { fireAndForget } from "../fire-and-forget.js";
import { ConnectionPresence, PresenceTracker } from "../presence.js";
import { rateLimitsFrame } from "../rate-limit-report.js";
import { bearerToken, selectSubprotocol } from "./auth.js";
import { ClientFrames, trackPresence } from "./client-frames.js";
import {
	type ClientInfo,
	type Connection,
	clientInfo,
	type ServerFrame,
	sendFrame,
} from "./connection.js";
import { EventPublisher } from "./event-publisher.js";
import { Subscriptions } from "./subscriptions.js";
import { communityTopic, userTopic } from "./topics.js";

export type { ChannelFrame, ServerFrame } from "./connection.js";

export type EventServerOptions = {
	isMain?: () => boolean;
};

const EVENTS_PATH = "/xrpc/social.colibri.beta.sync.subscribeEvents";
const HEARTBEAT_MS = 30_000;
const POLICY_VIOLATION = 1008;
const SERVICE_RESTART = 1012;

const writeStateFrame = (mode: WriteMode): ServerFrame => {
	return { $type: "social.colibri.beta.sync.defs#writeState", mode };
};

export class EventServer extends EventPublisher {
	private readonly wss = new WebSocketServer({
		noServer: true,
		handleProtocols: (protocols) => selectSubprotocol(protocols),
	});
	private readonly connections = new Set<Connection>();
	private readonly presence: PresenceTracker;
	private readonly connectionPresence: ConnectionPresence;
	private readonly subscriptions: Subscriptions;
	private readonly clientFrames: ClientFrames;
	private readonly stopWatchingAuthz: () => void;
	private heartbeat: NodeJS.Timeout | null = null;
	private writeMode: WriteMode = "normal";
	private draining = false;
	private shedding = false;

	constructor(ctx: AppContext, { isMain = () => true }: EventServerOptions = {}) {
		super(ctx);

		this.presence = new PresenceTracker({
			ctx,
			nodeId: ctx.nodeId,
			publish: (did, communities, frame) =>
				ctx.announce.toTopics([userTopic(did), ...communities.map(communityTopic)], frame),
		});

		this.connectionPresence = new ConnectionPresence({ ctx, nodeId: ctx.nodeId });
		this.subscriptions = new Subscriptions(ctx, this.topics, this.connections);

		this.clientFrames = new ClientFrames({
			ctx,
			topics: this.topics,
			subscriptions: this.subscriptions,
			presence: this.presence,
			connectionPresence: this.connectionPresence,
			isMain,
		});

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
			sendFrame(connection, writeStateFrame(mode));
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
			sendFrame(connection, frame);
		}
	}

	shedLoad(until: Date): void {
		const frame: ServerFrame = {
			$type: "social.colibri.beta.sync.defs#drainNotice",
			deadline: until.toISOString(),
		};

		this.shedding = true;

		for (const connection of this.connections) {
			sendFrame(connection, frame);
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

		for (const connection of this.connections) connection.socket.close(1001, "shutting down");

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
		sendFrame(connection, writeStateFrame(this.writeMode));
		sendFrame(connection, rateLimitsFrame(this.ctx.config));

		this.topics.subscribe(connection, [userTopic(did)]);
		void trackPresence(this.ctx.log, did, "opened", () => this.presence.opened(did));

		void trackPresence(this.ctx.log, did, "opened", () =>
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
				() => this.clientFrames.receive(connection, raw.toString()),
				{ did: connection.did },
			);
		});

		socket.on("close", () => {
			this.topics.forget(connection);
			this.connections.delete(connection);
			void trackPresence(this.ctx.log, did, "closed", () => this.presence.closed(did));

			void trackPresence(this.ctx.log, did, "closed", () =>
				this.connectionPresence.closed(connection.id),
			);
		});

		socket.on("error", () => socket.close());
	}

	revalidate(community: string): Promise<void> {
		return this.subscriptions.revalidate(community);
	}

	channelChanged(community: string, space: string, event: "update" | "delete"): void {
		this.publishToChannel(space, channelEvent(event, community, space));

		if (event === "delete") this.subscriptions.dropSpace(space);
	}

	threadDeleted(space: string): void {
		this.subscriptions.dropSpace(space);
	}

	communityDeleted(community: string): void {
		this.subscriptions.dropCommunity(community);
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
