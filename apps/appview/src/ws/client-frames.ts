import { social } from "@colibri-social/lexicons";
import type { NotifyWriteHint } from "@colibri-social/space-sync";
import type { AppContext } from "../context.js";
import { type ConnectionPresence, isOnlineState, type PresenceTracker } from "../presence.js";
import { type Connection, sendError, sendFrame } from "./connection.js";
import { authorityOf, type Subscriptions } from "./subscriptions.js";
import { channelTopic, type TopicIndex } from "./topics.js";

type ClientFrameDeps = {
	ctx: AppContext;
	topics: TopicIndex<Connection>;
	subscriptions: Subscriptions;
	presence: PresenceTracker;
	connectionPresence: ConnectionPresence;
	isMain: () => boolean;
};

type PresenceTransition = "opened" | "closed" | "requested" | "viewing" | "active";

const HINT_BUDGET = 20;
const HINT_WINDOW_MS = 10_000;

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

export const trackPresence = async (
	log: AppContext["log"],
	did: string,
	transition: PresenceTransition,
	work: () => Promise<void>,
): Promise<void> => {
	await work().catch((error: unknown) => {
		log.warn(
			{ did, transition, reason: error instanceof Error ? error.message : String(error) },
			"presence.failed",
		);
	});
};

export class ClientFrames {
	constructor(private readonly deps: ClientFrameDeps) {}

	async receive(connection: Connection, raw: string): Promise<void> {
		let parsed: unknown;

		try {
			parsed = JSON.parse(raw);
		} catch {
			sendError(connection, "InvalidFrame", "frames must be JSON");

			return;
		}

		const name = frameName(parsed);

		if (!name) {
			sendError(connection, "InvalidFrame", "unrecognised frame type");

			return;
		}

		const result = clientFrames[name].safeParse(parsed);

		if (!result.success) {
			sendError(connection, "InvalidFrame", result.message ?? "frame does not match its lexicon");

			return;
		}

		switch (name) {
			case "heartbeat":
				sendFrame(connection, { $type: "social.colibri.beta.sync.defs#ack" });

				return;
			case "subscribe":
				await this.deps.subscriptions.apply(connection, result.value as never, "subscribe");

				return;
			case "unsubscribe":
				await this.deps.subscriptions.apply(connection, result.value as never, "unsubscribe");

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
				await trackPresence(this.deps.ctx.log, connection.did, "active", () =>
					this.deps.connectionPresence.active(connection.id),
				);

				return;
			case "wroteTo":
				await this.applyWroteTo(connection, result.value as never);

				return;
			default:
				return;
		}
	}

	private async applyPresence(
		connection: Connection,
		frame: { onlineState?: string },
	): Promise<void> {
		const requested = frame.onlineState;

		if (requested === undefined) return;

		if (!isOnlineState(requested)) {
			sendError(connection, "InvalidFrame", `unknown online state '${requested}'`);

			return;
		}

		await trackPresence(this.deps.ctx.log, connection.did, "requested", () =>
			this.deps.presence.requested(connection.did, requested),
		);
	}

	private applyTyping(connection: Connection, frame: { channel: string }): void {
		if (!this.deps.topics.topicsOf(connection).includes(channelTopic(frame.channel))) return;

		this.deps.ctx.announce.toChannel(
			frame.channel,
			{
				$type: "social.colibri.beta.sync.defs#typingEvent",
				did: connection.did,
				channel: frame.channel,
			},
			connection.did,
		);
	}

	private async mayHint(connection: Connection, space: string): Promise<boolean> {
		if (this.deps.topics.topicsOf(connection).includes(channelTopic(space))) return true;
		if (authorityOf(space) === connection.did) return true;

		return this.deps.subscriptions.mayRead(connection.did, space);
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
			sendError(connection, "RateLimited", "too many write hints, slow down");

			return;
		}

		const hint: NotifyWriteHint = {
			trigger: "clientHint",
			notifiedAt,
			...(frame.rev ? { rev: frame.rev } : {}),
		};

		if (this.deps.isMain()) {
			this.deps.ctx.sync.notifyWrite(frame.space, connection.did, hint);

			return;
		}

		this.deps.ctx.announce.syncHint(frame.space, connection.did, hint);
	}

	private async applyViewChannel(
		connection: Connection,
		frame: { channel?: string },
	): Promise<void> {
		const channel = frame.channel ?? null;

		await trackPresence(this.deps.ctx.log, connection.did, "viewing", () =>
			this.deps.connectionPresence.viewing(connection.id, channel),
		);

		if (!channel) return;

		await trackPresence(this.deps.ctx.log, connection.did, "active", () =>
			this.deps.connectionPresence.active(connection.id),
		);
	}
}
