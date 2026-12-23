import type { ClientRequest, IncomingMessage } from "node:http";
import { emojiRegistry } from "@colibri-social/emoji";
import { asDatetime, asRecordKey, COLLECTIONS, SELF } from "@colibri-social/lexicons";
import { eq } from "drizzle-orm";
import { WebSocket } from "ws";
import { applyActivityRecord, clearActivityFrom } from "./activity.js";
import { ACTIVITY_COLLECTIONS, activityProviderFor } from "./activity-providers.js";
import { memberEvent } from "./announce.js";
import { actorBlocked } from "./blocklist/blocklist.js";
import { type Coalescer, createCoalescer } from "./coalesce.js";
import type { AppContext } from "./context.js";
import { isEmojiTracked } from "./emoji/backfill.js";
import { announceEmoji } from "./emoji/library.js";
import { applyEmojiChange } from "./emoji/writes.js";
import { appviewsOf } from "./federation/declared.js";
import { JETSTREAM_SUBPROTOCOL, jetstreamEndpoint } from "./jetstream-url.js";
import { count, observe } from "./metrics.js";
import { ActorViews } from "./views/actor.js";

const CURSOR_KEY = "jetstream.cursor";
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 60_000;
const EVENTS_PER_CURSOR_SAVE = 500;
const CURSOR_TOO_OLD = "CursorTooOld";
const REJECTION_BODY_MAX_BYTES = 4_096;
const REJECTION_BODY_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 15_000;
const IDLE_TIMEOUT_MS = 60_000;
const MAX_IN_FLIGHT = 8;
const EMOJI_ANNOUNCE_DELAY_MS = 2_000;
const EMOJI_ANNOUNCE_MAX_WAIT_MS = 15_000;

const EVENT_TYPE_PREFIX = "network.bsky.jetstream.subscribeEvents#";
const WANTED_KINDS = ["commit", "identity", "account"] as const;
const BSKY_PROFILE = "app.bsky.actor.profile";

const WANTED_COLLECTIONS = [
	COLLECTIONS.profile,
	COLLECTIONS.appview,
	BSKY_PROFILE,
	...ACTIVITY_COLLECTIONS,
	...emojiRegistry.collections,
];

type IdentityPayload = {
	seq: number;
	did: string;
	identity?: { handle?: string; seq?: number; time?: string };
};

type AccountPayload = {
	seq: number;
	did: string;
	account?: { active: boolean; status?: string; seq?: number; time?: string };
};

type CommitPayload = {
	seq: number;
	did: string;
	operation?: string;
	collection?: string;
	rkey?: string;
	cid?: string;
	record?: Record<string, unknown>;
};

type InfoPayload = { name: string; message?: string };

export type Payload = { $type?: string; seq?: number; did?: string; time?: string } & Partial<
	IdentityPayload & AccountPayload & CommitPayload & InfoPayload
>;

export const eventTime = (payload: Payload): number | null => {
	const time = payload.time ?? payload.identity?.time ?? payload.account?.time;
	const parsed = time ? Date.parse(time) : Number.NaN;

	return Number.isFinite(parsed) ? parsed : null;
};

type Frame = {
	$type?: string;
	payload?: Payload;
	error?: string;
	message?: string;
};

type Rejection = { error?: string; message?: string };

const readRejectionBody = async (response: IncomingMessage): Promise<string> => {
	response.setTimeout(REJECTION_BODY_TIMEOUT_MS, () => response.destroy());

	const chunks: Buffer[] = [];
	let total = 0;

	try {
		for await (const chunk of response) {
			const buffer = chunk as Buffer;

			total += buffer.byteLength;

			if (total > REJECTION_BODY_MAX_BYTES) break;

			chunks.push(buffer);
		}
	} catch {
		return Buffer.concat(chunks).toString("utf8");
	} finally {
		response.destroy();
	}

	return Buffer.concat(chunks).toString("utf8");
};

const parseRejection = (body: string): Rejection | null => {
	try {
		const parsed: unknown = JSON.parse(body);

		if (typeof parsed !== "object" || parsed === null) return null;

		return parsed as Rejection;
	} catch {
		return null;
	}
};

const payloadKind = (payload: Payload): string | null => {
	const type = payload.$type;

	if (typeof type !== "string" || !type.startsWith(EVENT_TYPE_PREFIX)) return null;

	return type.slice(EVENT_TYPE_PREFIX.length);
};

export type JetstreamOptions = {
	onIdentity?: (did: string, previousPds: string | null) => void;
	onAccountGone?: (did: string) => void;
	heartbeatMs?: number;
	idleTimeoutMs?: number;
	maxInFlight?: number;
	emojiAnnounceDelayMs?: number;
};

export class Jetstream {
	private socket: WebSocket | null = null;
	private cursor: number | null = null;
	private lastEventAt: number | null = null;
	private stopLag: (() => void) | null = null;
	private savedCursor: number | null = null;
	private sinceSave = 0;
	private attempt = 0;
	private stopped = false;
	private reconnectTimer: NodeJS.Timeout | null = null;
	private heartbeat: NodeJS.Timeout | null = null;
	private lastHeardAt = 0;
	private inFlight = 0;
	private emojiAnnounces: Coalescer | null = null;

	constructor(
		private readonly ctx: AppContext,
		private readonly options: JetstreamOptions = {},
	) {}

	async start(): Promise<void> {
		if (!this.ctx.config.JETSTREAM_ENABLED) {
			this.ctx.log.info("jetstream disabled, identity changes resolve on demand only");

			return;
		}

		this.stopped = false;
		this.emojiAnnounces = this.createEmojiAnnounces();

		this.stopLag = observe("jetstreamLag", () =>
			this.lastEventAt === null
				? []
				: [{ value: Math.max(0, (Date.now() - this.lastEventAt) / 1000) }],
		);

		this.cursor = await this.loadCursor();
		this.savedCursor = this.cursor;
		this.connect();
	}

	async stop(): Promise<void> {
		this.stopped = true;
		this.stopLag?.();
		this.stopLag = observe("jetstreamLag", () => [{ value: 0 }]);

		if (this.reconnectTimer) clearTimeout(this.reconnectTimer);

		this.reconnectTimer = null;
		this.stopHeartbeat();
		this.emojiAnnounces?.stop();
		this.emojiAnnounces = null;
		this.socket?.close();
		this.socket = null;
		await this.flushCursor();
	}

	private async loadCursor(): Promise<number | null> {
		const [row] = await this.ctx.database.db
			.select()
			.from(this.ctx.database.tables.serviceState)
			.where(eq(this.ctx.database.tables.serviceState.key, CURSOR_KEY))
			.limit(1);

		const parsed = row ? Number(row.value) : Number.NaN;

		return Number.isFinite(parsed) ? parsed : null;
	}

	private async flushCursor(): Promise<void> {
		const cursor = this.cursor;

		if (cursor === null || cursor === this.savedCursor) return;

		const row = {
			key: CURSOR_KEY,
			value: String(cursor),
			updatedAt: new Date().toISOString(),
		};

		await this.ctx.database.db
			.insert(this.ctx.database.tables.serviceState)
			.values(row)
			.onConflictDoUpdate({
				target: this.ctx.database.tables.serviceState.key,
				set: row,
			});

		this.savedCursor = cursor;
		this.sinceSave = 0;
	}

	private url(): string {
		const url = jetstreamEndpoint(this.ctx.config.JETSTREAM_URL);

		for (const kind of WANTED_KINDS) url.searchParams.append("kinds", kind);
		for (const collection of WANTED_COLLECTIONS) url.searchParams.append("collections", collection);

		if (this.cursor !== null) url.searchParams.set("cursor", String(this.cursor));

		return url.toString();
	}

	private connect(): void {
		if (this.stopped) return;

		const socket = new WebSocket(this.url(), [JETSTREAM_SUBPROTOCOL]);

		this.socket = socket;

		socket.on("open", () => {
			if (this.socket !== socket) return;

			this.attempt = 0;
			this.startHeartbeat(socket);
			this.ctx.log.info({ cursor: this.cursor }, "jetstream.connected");
		});

		socket.on("pong", () => {
			this.lastHeardAt = Date.now();
		});

		socket.on("message", (raw) => {
			this.lastHeardAt = Date.now();
			this.process(socket, raw.toString());
		});

		socket.on("unexpected-response", (request, response) => {
			void this.rejected(socket, request, response);
		});

		socket.on("close", () => {
			if (this.socket !== socket) return;

			this.socket = null;
			this.stopHeartbeat();

			void this.flushCursor().catch((error) =>
				this.ctx.log.warn({ error }, "jetstream.cursorSaveFailed"),
			);

			this.scheduleReconnect();
		});

		socket.on("error", (error) => {
			this.ctx.log.warn({ error: error.message }, "jetstream.error");

			if (this.socket !== socket) return;

			socket.close();
		});
	}

	private process(socket: WebSocket, raw: string): void {
		const limit = this.options.maxInFlight ?? MAX_IN_FLIGHT;

		this.inFlight += 1;

		if (this.inFlight >= limit && !socket.isPaused) socket.pause();

		void this.receive(raw)
			.catch((error) => this.ctx.log.warn({ error }, "jetstream.eventFailed"))
			.finally(() => {
				this.inFlight -= 1;

				if (this.inFlight < limit && socket.isPaused) socket.resume();
			});
	}

	private startHeartbeat(socket: WebSocket): void {
		this.stopHeartbeat();
		this.lastHeardAt = Date.now();

		this.heartbeat = setInterval(
			() => this.checkLiveness(socket),
			this.options.heartbeatMs ?? HEARTBEAT_MS,
		);

		this.heartbeat.unref?.();
	}

	private stopHeartbeat(): void {
		if (this.heartbeat) clearInterval(this.heartbeat);

		this.heartbeat = null;
	}

	private checkLiveness(socket: WebSocket): void {
		if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return;

		if (socket.isPaused) {
			this.lastHeardAt = Date.now();

			return;
		}

		const silentMs = Date.now() - this.lastHeardAt;

		if (silentMs < (this.options.idleTimeoutMs ?? IDLE_TIMEOUT_MS)) {
			socket.ping();

			return;
		}

		this.ctx.log.warn(
			{ code: "JetstreamIdle", silentMs, cursor: this.cursor },
			"jetstream.idleTimeout",
		);

		this.stopHeartbeat();
		socket.terminate();
	}

	private async rejected(
		socket: WebSocket,
		request: ClientRequest,
		response: IncomingMessage,
	): Promise<void> {
		const status = response.statusCode ?? 0;
		const body = await readRejectionBody(response);
		const rejection = parseRejection(body);

		request.destroy();

		if (this.socket === socket) this.socket = null;

		this.ctx.log.warn(
			{
				status,
				error: rejection?.error,
				detail: rejection?.message ?? (rejection ? undefined : body.slice(0, 200)),
				cursor: this.cursor,
			},
			"jetstream.rejected",
		);

		if (rejection?.error === CURSOR_TOO_OLD) {
			await this.dropCursor().catch((error) =>
				this.ctx.log.error({ err: error }, "jetstream.cursorResetFailed"),
			);
		}

		this.scheduleReconnect();
	}

	private async dropCursor(): Promise<void> {
		const stale = this.cursor;

		this.cursor = null;
		this.savedCursor = null;
		this.sinceSave = 0;

		await this.ctx.database.db
			.delete(this.ctx.database.tables.serviceState)
			.where(eq(this.ctx.database.tables.serviceState.key, CURSOR_KEY));

		this.attempt = 0;
		this.ctx.log.warn({ cursor: stale }, "jetstream.cursorDropped");
	}

	private scheduleReconnect(): void {
		if (this.stopped || this.reconnectTimer) return;

		this.attempt += 1;

		const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** Math.min(this.attempt, 6));

		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			this.connect();
		}, delay);

		this.reconnectTimer.unref?.();
	}

	private async receive(raw: string): Promise<void> {
		let frame: Frame;

		try {
			frame = JSON.parse(raw);
		} catch {
			return;
		}

		if (frame.$type === "error") {
			this.ctx.log.warn({ error: frame.error, detail: frame.message }, "jetstream.streamError");

			return;
		}

		if (frame.$type !== "message" || !frame.payload) return;

		const payload = frame.payload;
		const kind = payloadKind(payload);

		if (kind === "info") {
			this.ctx.log.warn({ name: payload.name, detail: payload.message }, "jetstream.info");

			return;
		}

		if (typeof payload.seq === "number") await this.advance(payload.seq, eventTime(payload));
		if (typeof payload.did !== "string") return;

		if (kind === "identity") {
			const previousPds = await this.forgetIdentity(payload.did);

			this.options.onIdentity?.(payload.did, previousPds);

			return;
		}

		if (kind === "commit") {
			await this.refreshProfile(payload);
			await this.refreshActivity(payload);
			await this.refreshEmoji(payload);
			await this.refreshDeclaredAppviews(payload);

			return;
		}

		if (kind === "account" && payload.account && !payload.account.active) {
			this.ctx.log.debug(
				{ did: payload.did, status: payload.account.status },
				"jetstream.accountGone",
			);

			this.options.onAccountGone?.(payload.did);
		}
	}

	private async advance(seq: number, at: number | null): Promise<void> {
		this.cursor = seq;
		this.lastEventAt = at ?? Date.now();
		count("jetstreamEvents");
		this.sinceSave += 1;

		if (this.sinceSave >= EVENTS_PER_CURSOR_SAVE) await this.flushCursor();
	}

	private async refreshProfile(payload: Payload): Promise<void> {
		const did = payload.did as string;

		if (payload.collection !== COLLECTIONS.profile && payload.collection !== BSKY_PROFILE) return;

		const deleted = payload.operation === "delete";

		if (!deleted && !payload.record) return;

		const value = deleted ? null : (payload.record as Record<string, unknown>);

		await this.ctx.database.db
			.update(this.ctx.database.tables.profileCache)
			.set({
				...(payload.collection === COLLECTIONS.profile ? { colibri: value } : { bsky: value }),
				fetchedAt: new Date().toISOString(),
			})
			.where(eq(this.ctx.database.tables.profileCache.did, did));

		await this.announceProfile(did);
	}

	private async refreshActivity(payload: Payload): Promise<void> {
		const collection = payload.collection;

		if (collection === undefined) return;

		const provider = activityProviderFor(collection);

		if (!provider) return;

		const did = payload.did as string;

		if (payload.operation === "delete" || !payload.record) {
			await clearActivityFrom(this.ctx, did, provider.source);

			return;
		}

		await applyActivityRecord(this.ctx, did, collection, payload.record);
	}

	private async refreshEmoji(payload: Payload): Promise<void> {
		const { collection, rkey } = payload;

		if (collection === undefined || rkey === undefined) return;
		if (!emojiRegistry.forCollection(collection)) return;

		const did = payload.did as string;

		if (!(await isEmojiTracked(this.ctx, did))) return;

		const deleted = payload.operation === "delete" || !payload.record;

		await applyEmojiChange(this.ctx, {
			owner: did,
			collection,
			rkey,
			cid: payload.cid ?? null,
			value: deleted ? null : (payload.record as Record<string, unknown>),
		});

		this.emojiAnnounces?.schedule(did);
	}

	private createEmojiAnnounces(): Coalescer {
		return createCoalescer({
			delayMs: this.options.emojiAnnounceDelayMs ?? EMOJI_ANNOUNCE_DELAY_MS,
			maxWaitMs: EMOJI_ANNOUNCE_MAX_WAIT_MS,
			run: async (did) => {
				const community = await this.ctx.loader.community(did);

				await announceEmoji(this.ctx, did, community ? "community" : "user");
			},
			onError: (did, error) => this.ctx.log.warn({ did, err: error }, "emoji.announceFailed"),
		});
	}

	private async refreshDeclaredAppviews(payload: Payload): Promise<void> {
		if (payload.collection !== COLLECTIONS.appview || payload.rkey !== SELF) return;
		if (await actorBlocked(this.ctx, payload.did as string, "federation")) return;

		const deleted = payload.operation === "delete" || !payload.record;

		await this.ctx.declaredAppviews.update(
			payload.did as string,
			deleted ? [] : appviewsOf(payload.record),
		);
	}

	private async announceProfile(did: string): Promise<void> {
		const { db, tables } = this.ctx.database;
		const rows = await db.select().from(tables.members).where(eq(tables.members.did, did));

		if (rows.length === 0) return;

		const actor = await new ActorViews(this.ctx).one(did);

		for (const row of rows) {
			this.ctx.announce.toCommunity(
				row.community,
				memberEvent("update", row.community, {
					actor,
					roles: row.roles.map(asRecordKey),
					joinedAt: asDatetime(row.joinedAt),
					nickname: row.nickname ?? undefined,
				}),
			);
		}
	}

	private async forgetIdentity(did: string): Promise<string | null> {
		const [known] = await this.ctx.database.db
			.delete(this.ctx.database.tables.identityCache)
			.where(eq(this.ctx.database.tables.identityCache.did, did))
			.returning({ pds: this.ctx.database.tables.identityCache.pds });

		await this.ctx.database.db
			.delete(this.ctx.database.tables.profileCache)
			.where(eq(this.ctx.database.tables.profileCache.did, did));

		return known?.pds ?? null;
	}
}
