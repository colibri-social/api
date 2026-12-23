import type { Database } from "@colibri-social/appview-db";
import { eq } from "drizzle-orm";
import type pg from "pg";
import { dispatch, type HandlerLimits, timingFor } from "./bus-dispatch.js";
import { BUS_CHANNEL, busClient, type Envelope, postgresBusSender } from "./bus-sender.js";
import { count, observe, record } from "./metrics.js";

const RECONNECT_MS = 2_000;

export const REPLAY_WAIT_MS = 2_000;

const PROBE_MS = 15_000;

const STALE_MS = 45_000;

export type BusDelivery<M> = {
	message: M;
	origin: string;
	lsn: string | null;
	local: boolean;
};

export type BusHandler<M> = (delivery: BusDelivery<M>) => void | Promise<void>;

export type EventBus<M> = {
	readonly nodeId: string;
	publish: (message: M) => void;
	subscribe: (handler: BusHandler<M>) => () => void;
	stalledMs: () => number;
	close: () => Promise<void>;
};

export type BusLog = {
	warn: (detail: Record<string, unknown>, event: string) => void;
	error: (detail: Record<string, unknown>, event: string) => void;
};

type ListenerDrop = "error" | "end" | "stale" | "probeFailed" | "primaryChanged";

const parseEnvelope = (raw: string): Envelope | null => {
	try {
		return JSON.parse(raw) as Envelope;
	} catch {
		return null;
	}
};

export const memoryBus = <M>(
	nodeId: string,
	log: BusLog,
	limits: HandlerLimits<M> = {},
): EventBus<M> => {
	const handlers = new Set<BusHandler<M>>();
	const timing = timingFor(limits);
	let local: Promise<void> = Promise.resolve();

	return {
		nodeId,
		publish: (message) => {
			local = local.then(() =>
				dispatch(
					handlers,
					{ message, origin: nodeId, lsn: null, local: true },
					log,
					timing(message),
				),
			);
		},
		subscribe: (handler) => {
			handlers.add(handler);

			return () => handlers.delete(handler);
		},
		stalledMs: () => 0,
		close: async () => {
			handlers.clear();
		},
	};
};

export type PostgresBusOptions<M> = HandlerLimits<M> & {
	url: string;
	nodeId: string;
	database: Database;
	log: BusLog;
	probeMs?: number;
	staleMs?: number;
	queryTimeoutMs?: number;
};

export const postgresBus = async <M>({
	url,
	nodeId,
	database,
	log,
	kindOf = () => "message",
	slowHandlerMs,
	handlerTimeoutMs,
	probeMs = PROBE_MS,
	staleMs = STALE_MS,
	queryTimeoutMs,
}: PostgresBusOptions<M>): Promise<EventBus<M>> => {
	const handlers = new Set<BusHandler<M>>();
	const timing = timingFor({ kindOf, slowHandlerMs, handlerTimeoutMs });
	const connection = { url, nodeId, database, queryTimeoutMs };
	const sender = postgresBusSender<M>({ ...connection, log, kindOf });
	let closed = false;
	let listener: pg.Client | null = null;
	let inbound: Promise<void> = Promise.resolve();
	let local: Promise<void> = Promise.resolve();
	let inboundPending = 0;
	let heardAt = Date.now();
	let progressAt = Date.now();
	let probeInFlight = false;

	const loadPayload = async (id: string): Promise<unknown> => {
		const { db, tables } = database;

		const [row] = await db
			.select({ payload: tables.eventPayloads.payload })
			.from(tables.eventPayloads)
			.where(eq(tables.eventPayloads.id, id))
			.limit(1);

		return row?.payload;
	};

	const receive = async (envelope: Envelope): Promise<void> => {
		if (envelope.p || envelope.o === nodeId) {
			return;
		}

		if (envelope.r && envelope.l) {
			const caughtUp = await database.waitForReplay(envelope.l, REPLAY_WAIT_MS);

			count("busReplayWaits", {
				stage: "payload",
				outcome: caughtUp ? "caughtUp" : "behind",
			});
		}

		const message = (envelope.r ? await loadPayload(envelope.r) : envelope.m) as M | undefined;

		if (message === undefined) {
			log.warn({ ref: envelope.r }, "bus.payloadMissing");

			return;
		}

		const kind = kindOf(message);

		count("busFrames", { direction: "received", kind });

		await dispatch(
			handlers,
			{ message, origin: envelope.o, lsn: envelope.l, local: false },
			log,
			timing(message),
		);

		if (envelope.s !== undefined) {
			record("busDeliveryLag", Math.max(0, (Date.now() - envelope.s) / 1000), { kind });
		}
	};

	const listen = async (): Promise<void> => {
		const client = await busClient("listener", connection);

		client.on("notification", (notification) => {
			if (notification.channel !== BUS_CHANNEL || !notification.payload) {
				return;
			}

			heardAt = Date.now();

			const envelope = parseEnvelope(notification.payload);

			if (!envelope) {
				log.error({ bytes: notification.payload.length }, "bus.receiveFailed");

				return;
			}

			if (envelope.p) {
				return;
			}

			if (inboundPending === 0) progressAt = Date.now();

			inboundPending += 1;

			inbound = inbound
				.then(() => receive(envelope))
				.catch((error: unknown) => {
					log.error({ err: error }, "bus.receiveFailed");
				})
				.finally(() => {
					inboundPending -= 1;
					progressAt = Date.now();
				});
		});

		client.on("error", (error) => {
			log.error({ err: error }, "bus.listenerFailed");
			reconnect(client, "error");
		});

		client.on("end", () => reconnect(client, "end"));

		await client.connect();
		await client.query(`listen ${BUS_CHANNEL}`);
		heardAt = Date.now();
		listener = client;
	};

	const reconnect = (client: pg.Client, reason: ListenerDrop) => {
		if (closed || listener !== client) {
			return;
		}

		listener = null;
		count("busReconnects", { client: "listener", reason });

		const retry = () => {
			if (closed) {
				return;
			}

			void listen().catch((error: unknown) => {
				log.warn({ err: error }, "bus.reconnectFailed");
				setTimeout(retry, RECONNECT_MS).unref?.();
			});
		};

		setTimeout(retry, RECONNECT_MS).unref?.();
	};

	const dropListener = (client: pg.Client, reason: ListenerDrop) => {
		reconnect(client, reason);
		void client.end().catch(() => {});
	};

	const probe = async (): Promise<void> => {
		const client = listener;

		if (!client || probeInFlight) {
			return;
		}

		const ageMs = Date.now() - heardAt;

		if (ageMs > staleMs) {
			log.warn({ ageSeconds: Math.round(ageMs / 1000) }, "bus.listenerStale");
			dropListener(client, "stale");

			return;
		}

		const envelope: Envelope = { o: nodeId, l: null, s: Date.now(), p: true };

		probeInFlight = true;

		await client
			.query("select pg_notify($1, $2)", [BUS_CHANNEL, JSON.stringify(envelope)])
			.catch((error: unknown) => {
				log.warn({ err: error }, "bus.probeFailed");
				dropListener(client, "probeFailed");
			})
			.finally(() => {
				probeInFlight = false;
			});
	};

	await listen();

	const probing = setInterval(() => void probe(), probeMs);

	probing.unref?.();

	const stopQueueGauge = observe("busQueue", () => [
		{ value: inboundPending, attributes: { queue: "inbound" } },
		{ value: sender.pending(), attributes: { queue: "outbound" } },
	]);

	const stopAgeGauge = observe("busListenerAge", () => [
		{ value: Math.max(0, (Date.now() - heardAt) / 1000) },
	]);

	const stopFollowing = database.onPrimaryChange((primary) => {
		log.warn(
			{ host: new URL(primary.replace(/^postgres(ql)?:/, "http:")).hostname },
			"bus.primaryChanged",
		);

		const staleListener = listener;

		if (staleListener) dropListener(staleListener, "primaryChanged");
	});

	return {
		nodeId,
		publish: (message) => {
			local = local.then(() =>
				dispatch(
					handlers,
					{ message, origin: nodeId, lsn: null, local: true },
					log,
					timing(message),
				),
			);

			sender.publish(message);
		},
		subscribe: (handler) => {
			handlers.add(handler);

			return () => handlers.delete(handler);
		},
		stalledMs: () => {
			return inboundPending > 0 ? Date.now() - progressAt : 0;
		},
		close: async () => {
			closed = true;
			clearInterval(probing);
			stopQueueGauge();
			stopAgeGauge();
			stopFollowing();
			handlers.clear();
			await sender.close();

			const client = listener;

			listener = null;
			await client?.end().catch(() => {});
		},
	};
};
