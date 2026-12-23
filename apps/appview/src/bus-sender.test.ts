import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BusDelivery, type EventBus, postgresBus } from "./bus.js";
import { type BusSender, postgresBusSender } from "./bus-sender.js";

type Message = { n: number; text?: string };

const adminUrl = process.env.TEST_DATABASE_URL;
const log = { warn: vi.fn(), error: vi.fn() };

describe.skipIf(!adminUrl)("a sender-only bus", () => {
	let database: TestDatabase;
	let sender: BusSender<Message>;
	let node: EventBus<Message>;
	let other: EventBus<Message>;
	let onNode: BusDelivery<Message>[];
	let onOther: BusDelivery<Message>[];

	const busFor = async (nodeId: string, received: BusDelivery<Message>[]) => {
		const bus = await postgresBus<Message>({ url: database.url, nodeId, database, log });

		bus.subscribe((delivery) => void received.push(delivery));

		return bus;
	};

	const connectionsOf = async (nodeId: string): Promise<string[]> => {
		const client = new pg.Client({ connectionString: database.url });

		await client.connect();

		const { rows } = await client.query<{ name: string }>(
			`select application_name as name from pg_stat_activity
				where datname = current_database() and application_name like $1`,
			[`colibri-bus-%-${nodeId}`],
		);

		await client.end();

		return rows.map(({ name }) => name);
	};

	beforeEach(async () => {
		database = await openTestDatabase();
		onNode = [];
		onOther = [];
		node = await busFor("hel-1", onNode);
		other = await busFor("stl-1", onOther);

		sender = postgresBusSender<Message>({
			url: database.url,
			nodeId: "hel-1:sync",
			database,
			log,
		});
	});

	afterEach(async () => {
		await sender.close();
		await Promise.all([node.close(), other.close()]);
		await database.destroy();
	});

	it("reaches every node in order, including the one it runs on", async () => {
		for (let n = 1; n <= 20; n += 1) sender.publish({ n });

		await vi.waitFor(() => {
			expect(onNode).toHaveLength(20);
			expect(onOther).toHaveLength(20);
		});

		const expected = Array.from({ length: 20 }, (_, index) => index + 1);

		expect(onNode.map(({ message }) => message.n)).toEqual(expected);
		expect(onOther.map(({ message }) => message.n)).toEqual(expected);
		expect(onNode[0]).toMatchObject({ origin: "hel-1:sync", local: false });
	});

	it("doesn't listen for messages", async () => {
		sender.publish({ n: 1 });

		await vi.waitFor(() => expect(onNode).toHaveLength(1));

		expect(await connectionsOf("hel-1:sync")).toEqual(["colibri-bus-publisher-hel-1:sync"]);
	});

	it("sends everything that's still waiting before it closes", async () => {
		const text = "x".repeat(20_000);

		sender.publish({ n: 1 });
		sender.publish({ n: 2, text });
		sender.publish({ n: 3 });

		expect(sender.pending()).toBe(3);

		await sender.close();

		expect(sender.pending()).toBe(0);

		await vi.waitFor(() => expect(onOther).toHaveLength(3));

		expect(onOther.map(({ message }) => message)).toEqual([{ n: 1 }, { n: 2, text }, { n: 3 }]);
		await vi.waitFor(async () => expect(await connectionsOf("hel-1:sync")).toEqual([]));
	});
});
