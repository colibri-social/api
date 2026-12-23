import { randomUUID } from "node:crypto";
import { type Database, resolvePrimaryUrl } from "@colibri-social/appview-db";
import pg from "pg";
import type { BusLog } from "./bus.js";
import { count } from "./metrics.js";

export type Envelope = {
	o: string;
	l: string | null;
	m?: unknown;
	r?: string;
	s?: number;
	p?: true;
};

export type BusConnection = {
	url: string;
	nodeId: string;
	database: Database;
	queryTimeoutMs?: number;
};

export type BusSender<M> = {
	readonly nodeId: string;
	publish: (message: M) => void;
	pending: () => number;
	close: () => Promise<void>;
};

export type BusSenderOptions<M> = BusConnection & {
	log: BusLog;
	kindOf?: (message: M) => string;
};

type PublisherDrop = "error" | "failed" | "primaryChanged";

export const BUS_CHANNEL = "colibri_events";

const NOTIFY_LIMIT_BYTES = 7_900;

const QUERY_TIMEOUT_MS = 5_000;

const KEEPALIVE_DELAY_MS = 10_000;

export const busClient = async (
	role: "listener" | "publisher",
	{ url, nodeId, database, queryTimeoutMs = QUERY_TIMEOUT_MS }: BusConnection,
): Promise<pg.Client> => {
	return new pg.Client({
		connectionString: (await database.primaryUrl()) ?? (await resolvePrimaryUrl(url)),
		application_name: `colibri-bus-${role}-${nodeId}`,
		keepAlive: true,
		keepAliveInitialDelayMillis: KEEPALIVE_DELAY_MS,
		query_timeout: queryTimeoutMs,
	});
};

export const postgresBusSender = <M>({
	log,
	kindOf = () => "message",
	...connection
}: BusSenderOptions<M>): BusSender<M> => {
	const { nodeId, database } = connection;
	let publisher: pg.Client | null = null;
	let queue: Promise<void> = Promise.resolve();
	let pending = 0;

	const dropPublisher = (client: pg.Client, reason: PublisherDrop) => {
		if (publisher !== client) {
			return;
		}

		publisher = null;
		count("busReconnects", { client: "publisher", reason });
		void client.end().catch(() => {});
	};

	const publisherClient = async (): Promise<pg.Client> => {
		if (publisher) {
			return publisher;
		}

		const client = await busClient("publisher", connection);

		client.on("error", (error) => {
			log.warn({ err: error }, "bus.publisherFailed");
			dropPublisher(client, "error");
		});

		await client.connect();
		publisher = client;

		return client;
	};

	const notify = async (message: M, ref: string | null): Promise<void> => {
		const client = await publisherClient();

		try {
			const lsn = await client.query<{ lsn: string | null }>(
				"select case when pg_is_in_recovery() then null else pg_current_wal_lsn()::text end as lsn",
			);

			const position = lsn.rows[0]?.lsn ?? null;
			const sentAt = Date.now();

			const envelope: Envelope = ref
				? { o: nodeId, l: position, r: ref, s: sentAt }
				: { o: nodeId, l: position, m: message, s: sentAt };

			await client.query("select pg_notify($1, $2)", [BUS_CHANNEL, JSON.stringify(envelope)]);
		} catch (error) {
			dropPublisher(client, "failed");

			throw error;
		}
	};

	const send = async (message: M): Promise<void> => {
		const inline = JSON.stringify(message);
		let ref: string | null = null;

		if (Buffer.byteLength(inline) > NOTIFY_LIMIT_BYTES) {
			ref = randomUUID();

			await database.db.insert(database.tables.eventPayloads).values({
				id: ref,
				payload: message as Record<string, unknown>,
				createdAt: new Date().toISOString(),
			});
		}

		await notify(message, ref);
		count("busFrames", { direction: "sent", kind: kindOf(message) });
	};

	const stopFollowing = database.onPrimaryChange(() => {
		if (publisher) dropPublisher(publisher, "primaryChanged");
	});

	return {
		nodeId,
		publish: (message) => {
			pending += 1;

			queue = queue
				.then(() => send(message))
				.catch((error: unknown) => {
					log.error({ err: error }, "bus.publishFailed");
				})
				.finally(() => {
					pending -= 1;
				});
		},
		pending: () => pending,
		close: async () => {
			stopFollowing();
			await queue;

			const client = publisher;

			publisher = null;
			await client?.end().catch(() => {});
		},
	};
};
