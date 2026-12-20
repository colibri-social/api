import { connect, createServer, type Server, type Socket } from "node:net";
import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BusDelivery, type EventBus, memoryBus, postgresBus } from "./bus.js";
import { type MetricsHandle, startMetrics } from "./metrics.js";

type Message = { n: number; text?: string };

type FreezingProxy = {
	url: string;
	freeze: () => void;
	close: () => Promise<void>;
};

const log = { warn: vi.fn(), error: vi.fn() };

const collect = (bus: EventBus<Message>) => {
	const received: BusDelivery<Message>[] = [];

	bus.subscribe((delivery) => {
		received.push(delivery);
	});

	return received;
};

describe("memoryBus", () => {
	it("delivers locally, in publish order, even when a handler is slow", async () => {
		const bus = memoryBus<Message>("node-a", log);
		const order: number[] = [];

		bus.subscribe(async ({ message }) => {
			if (message.n === 1) {
				await new Promise((resolve) => setTimeout(resolve, 20));
			}

			order.push(message.n);
		});

		bus.publish({ n: 1 });
		bus.publish({ n: 2 });

		await vi.waitFor(() => expect(order).toEqual([1, 2]));
	});

	it("marks deliveries as local with no WAL position", async () => {
		const bus = memoryBus<Message>("node-a", log);
		const received = collect(bus);

		bus.publish({ n: 1 });

		await vi.waitFor(() =>
			expect(received).toEqual([{ message: { n: 1 }, origin: "node-a", lsn: null, local: true }]),
		);
	});

	it("keeps delivering after a handler throws", async () => {
		const bus = memoryBus<Message>("node-a", log);
		const received = collect(bus);

		bus.subscribe(() => {
			throw new Error("boom");
		});

		bus.publish({ n: 1 });
		bus.publish({ n: 2 });

		await vi.waitFor(() => expect(received.map(({ message }) => message.n)).toEqual([1, 2]));
	});

	it("logs a handler that runs past the slow threshold", async () => {
		const warn = vi.fn();

		const bus = memoryBus<Message>(
			"node-a",
			{ warn, error: vi.fn() },
			{
				kindOf: () => "thread",
				slowHandlerMs: 10,
			},
		);

		bus.subscribe(async () => {
			await new Promise((resolve) => setTimeout(resolve, 30));
		});

		bus.publish({ n: 1 });

		await vi.waitFor(() =>
			expect(warn).toHaveBeenCalledWith(
				expect.objectContaining({ kind: "thread", local: true }),
				"bus.handlerSlow",
			),
		);
	});

	it("moves on to the next frame when a handler hangs past the timeout", async () => {
		const warn = vi.fn();

		const bus = memoryBus<Message>(
			"node-a",
			{ warn, error: vi.fn() },
			{
				kindOf: () => "thread",
				handlerTimeoutMs: 20,
			},
		);

		const delivered: number[] = [];

		bus.subscribe(async ({ message }) => {
			if (message.n === 1) await new Promise(() => {});

			delivered.push(message.n);
		});

		bus.publish({ n: 1 });
		bus.publish({ n: 2 });

		await vi.waitFor(() => expect(delivered).toEqual([2]));

		expect(warn).toHaveBeenCalledWith(
			{ kind: "thread", ms: 20, local: true },
			"bus.handlerTimedOut",
		);
	});
});

const freezingProxy = async (databaseUrl: string): Promise<FreezingProxy> => {
	const upstream = new URL(databaseUrl);
	const open = new Set<{ client: Socket; server: Socket }>();
	const frozen = new Set<Socket>();

	const proxy: Server = createServer((client) => {
		const server = connect(Number(upstream.port || 5432), upstream.hostname);
		const pair = { client, server };

		open.add(pair);

		client.on("data", (chunk) => {
			if (!frozen.has(client)) server.write(chunk);
		});

		server.on("data", (chunk) => {
			if (!frozen.has(client)) client.write(chunk);
		});

		const release = () => {
			open.delete(pair);
			client.destroy();
			server.destroy();
		};

		client.on("close", release);
		server.on("close", release);
		client.on("error", release);
		server.on("error", release);
	});

	await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));

	const address = proxy.address();
	const port = typeof address === "object" && address ? address.port : 0;
	const url = new URL(databaseUrl);

	url.hostname = "127.0.0.1";
	url.port = String(port);

	return {
		url: url.toString(),
		freeze: () => {
			for (const { client } of open) frozen.add(client);
		},
		close: async () => {
			for (const { client, server } of open) {
				client.destroy();
				server.destroy();
			}

			await new Promise<void>((resolve) => proxy.close(() => resolve()));
		},
	};
};

const scrape = async (port: number): Promise<string> => {
	let body = "";

	for (let attempt = 0; attempt < 20 && body === ""; attempt += 1) {
		body = await fetch(`http://127.0.0.1:${port}/metrics`)
			.then((response) => response.text())
			.catch(async () => {
				await new Promise((resolve) => setTimeout(resolve, 50));

				return "";
			});
	}

	return body;
};

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)("postgresBus", () => {
	let database: TestDatabase;
	let metrics: MetricsHandle | null = null;
	const buses: EventBus<Message>[] = [];
	const proxies: FreezingProxy[] = [];

	const busFor = async (nodeId: string, via?: FreezingProxy) => {
		const bus = await postgresBus<Message>({
			url: via?.url ?? database.url,
			nodeId,
			database: via ? { ...database, primaryUrl: async () => via.url } : database,
			log,
			kindOf: () => "test",
			probeMs: 100,
			staleMs: 1_000,
			queryTimeoutMs: 300,
		});

		buses.push(bus);

		return bus;
	};

	beforeEach(async () => {
		database = await openTestDatabase();
	});

	afterEach(async () => {
		await Promise.all(buses.splice(0).map((bus) => bus.close()));
		await Promise.all(proxies.splice(0).map((proxy) => proxy.close()));
		await metrics?.stop();
		metrics = null;
		await database.destroy();
	});

	const proxy = async () => {
		const created = await freezingProxy(database.url);

		proxies.push(created);

		return created;
	};

	it("reaches other nodes once, with the primary's WAL position", async () => {
		const a = await busFor("node-a");
		const b = await busFor("node-b");
		const onA = collect(a);
		const onB = collect(b);

		a.publish({ n: 1 });

		await vi.waitFor(() => expect(onB).toHaveLength(1));

		expect(onB[0]).toMatchObject({ message: { n: 1 }, origin: "node-a", local: false });
		expect(onB[0]?.lsn).toMatch(/^[0-9A-F]+\/[0-9A-F]+$/);

		await new Promise((resolve) => setTimeout(resolve, 100));

		expect(onA).toEqual([{ message: { n: 1 }, origin: "node-a", lsn: null, local: true }]);
	});

	it("keeps the publish order across nodes", async () => {
		const a = await busFor("node-a");
		const b = await busFor("node-b");
		const onB = collect(b);

		for (let n = 1; n <= 20; n += 1) {
			a.publish({ n });
		}

		await vi.waitFor(() => expect(onB).toHaveLength(20));

		expect(onB.map(({ message }) => message.n)).toEqual(
			Array.from({ length: 20 }, (_, index) => index + 1),
		);
	});

	it("carries a payload over the notify limit through the payload table", async () => {
		const a = await busFor("node-a");
		const b = await busFor("node-b");
		const onB = collect(b);
		const text = "x".repeat(20_000);

		a.publish({ n: 1, text });

		await vi.waitFor(() => expect(onB).toHaveLength(1));

		expect(onB[0]?.message.text).toBe(text);

		const stored = await database.db.select().from(database.tables.eventPayloads);

		expect(stored).toHaveLength(1);
	});

	it("reconnects a listener whose connection stops answering", async () => {
		const via = await proxy();
		const a = await busFor("node-a");
		const b = await busFor("node-b", via);
		const onB = collect(b);

		a.publish({ n: 1 });

		await vi.waitFor(() => expect(onB).toHaveLength(1));

		via.freeze();

		await vi.waitFor(
			async () => {
				a.publish({ n: 2 });

				await new Promise((resolve) => setTimeout(resolve, 100));

				expect(onB.some(({ message }) => message.n === 2)).toBe(true);
			},
			{ timeout: 8_000, interval: 200 },
		);

		expect(log.warn).toHaveBeenCalledWith(expect.anything(), "bus.probeFailed");
	});

	it("replaces a publisher whose connection stops answering", async () => {
		const via = await proxy();
		const a = await busFor("node-a", via);
		const b = await busFor("node-b");
		const onB = collect(b);

		a.publish({ n: 1 });

		await vi.waitFor(() => expect(onB).toHaveLength(1));

		via.freeze();
		a.publish({ n: 2 });

		await vi.waitFor(() =>
			expect(log.error).toHaveBeenCalledWith(expect.anything(), "bus.publishFailed"),
		);

		a.publish({ n: 3 });

		await vi.waitFor(() => expect(onB.some(({ message }) => message.n === 3)).toBe(true));
	});

	it("reports frames, delivery lag and listener age", async () => {
		const port = 19_000 + Math.floor(Math.random() * 1_000);

		metrics = startMetrics({ host: "127.0.0.1", port, attributes: { node: "eu-1" } });

		const a = await busFor("node-a");
		const b = await busFor("node-b");
		const onB = collect(b);

		a.publish({ n: 1 });

		await vi.waitFor(() => expect(onB).toHaveLength(1));

		const body = await scrape(port);

		expect(body).toMatch(/colibri_bus_frames_total\{node="eu-1",direction="sent",kind="test"\} 1/);

		expect(body).toMatch(
			/colibri_bus_frames_total\{node="eu-1",direction="received",kind="test"\} 1/,
		);

		expect(body).toMatch(/colibri_bus_delivery_lag_seconds_count\{node="eu-1",kind="test"\} 1/);
		expect(body).toMatch(/colibri_bus_listener_age_seconds\{node="eu-1"\} \d/);
		expect(body).toMatch(/colibri_bus_queue\{node="eu-1",queue="inbound"\} \d/);
	});
});
