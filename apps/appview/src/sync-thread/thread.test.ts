import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { SecretBox } from "@colibri-social/community";
import { channelSpace, preferencesSpace, SPACE_TYPES } from "@colibri-social/lexicons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventMessage } from "../announce.js";
import { type BusDelivery, type EventBus, postgresBus } from "../bus.js";
import { type Config, loadConfig } from "../config.js";
import { type SyncThread, type SyncThreadOptions, startSyncThread } from "./thread.js";

const BUILT_WORKER = new URL("../../dist/sync-thread/worker.js", import.meta.url);
const COMMUNITY = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const ALICE = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const CHANNEL = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchan");
const PERSONAL = preferencesSpace(ALICE);

const adminUrl = process.env.TEST_DATABASE_URL;

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const calls = {
	primaryConfirmed: vi.fn(async () => true),
	credentialsChanged: vi.fn(),
	spaceDeleted: vi.fn(),
};

const onDied = vi.fn();

let thread: SyncThread | null = null;

const configFor = (databaseUrl: string, network: string): Config => {
	return loadConfig({
		NODE_ENV: "test",
		LOG_LEVEL: "fatal",
		NODE_ID: "hel-1",
		DATABASE_URL: databaseUrl,
		SIGNING_KEY: randomBytes(32).toString("hex"),
		CREDENTIAL_ENCRYPTION_KEY: SecretBox.generateKeyBase64(),
		APPVIEW_DID: "did:web:appview.test",
		PUBLIC_URL: "https://appview.test",
		PDS_URL: network,
		PLC_URL: network,
		COMMUNITY_HANDLE_DOMAIN: "pds.test",
		VOICE_ENABLED: "false",
	});
};

const start = (
	config: Config,
	entry: URL,
	timing: Pick<SyncThreadOptions, "stopTimeoutMs" | "pingIntervalMs"> = {},
): SyncThread => {
	thread = startSyncThread({
		config,
		nodeId: "hel-1",
		calls,
		log,
		onDied,
		entry,
		...timing,
	});

	return thread;
};

beforeEach(() => {
	vi.clearAllMocks();
});

afterEach(async () => {
	await thread?.kill();
	thread = null;
});

describe("a sync thread that misbehaves", () => {
	const config = configFor("file:unused.db", "http://127.0.0.1:9");

	it("is reported when it exits by itself", async () => {
		start(config, new URL("data:text/javascript,process.exit(3)"));

		await vi.waitFor(() => expect(onDied).toHaveBeenCalledTimes(1));

		expect(onDied.mock.calls[0]?.[0]).toMatchObject({
			message: "the sync thread exited with code 3",
		});
	});

	it("is reported with its error when it crashes", async () => {
		start(config, new URL("data:text/javascript,throw new Error('out of luck')"));

		await vi.waitFor(() => expect(onDied).toHaveBeenCalledTimes(1));

		expect(onDied.mock.calls[0]?.[0]).toMatchObject({ message: "out of luck" });
	});

	it("is ended when it runs out of memory", async () => {
		const hungry = "const kept=[];for(;;)kept.push(new Array(1000).fill(Math.random()))";

		start({ ...config, SYNC_THREAD_HEAP_MB: 64 }, new URL(`data:text/javascript,${hungry}`));

		await vi.waitFor(() => expect(onDied).toHaveBeenCalledTimes(1), 20_000);

		expect(onDied.mock.calls[0]?.[0]).toMatchObject({ code: "ERR_WORKER_OUT_OF_MEMORY" });
	}, 25_000);

	it("is ended when it hangs", async () => {
		start(config, new URL("data:text/javascript,for(;;){}"), { pingIntervalMs: 10 });

		await vi.waitFor(() => expect(onDied).toHaveBeenCalledTimes(1), 5_000);

		expect(onDied.mock.calls[0]?.[0]).toMatchObject({
			message: "the sync thread didn't answer for 120 ms",
		});
	});

	it("keeps running while it answers", async () => {
		const answering = `import { parentPort } from "node:worker_threads";
			parentPort.on("message", ({ id }) => parentPort.postMessage({ t: "answer", id }));`;

		start(config, new URL(`data:text/javascript,${encodeURIComponent(answering)}`), {
			pingIntervalMs: 40,
		});

		await new Promise((resolve) => setTimeout(resolve, 1_000));

		expect(onDied).not.toHaveBeenCalled();
	});

	it("is ended when it doesn't answer a stop in time", async () => {
		const hanging = start(config, new URL("data:text/javascript,setInterval(()=>{},1000)"), {
			stopTimeoutMs: 50,
		});

		await hanging.stop();

		expect(log.warn).toHaveBeenCalledWith(expect.anything(), "syncThread.stopFailed");
		expect(onDied).not.toHaveBeenCalled();
	});
});

describe.skipIf(!adminUrl)("the built sync thread", () => {
	let database: TestDatabase;
	let bus: EventBus<EventMessage>;
	let received: BusDelivery<EventMessage>[];
	let silentNetwork: Server;

	const receivedOf = (kind: EventMessage["t"]) => {
		return received.filter(({ message }) => message.t === kind);
	};

	beforeEach(async () => {
		database = await openTestDatabase();
		received = [];
		silentNetwork = createServer(() => {});

		await new Promise<void>((resolve) => silentNetwork.listen(0, "127.0.0.1", resolve));

		bus = await postgresBus<EventMessage>({
			url: database.url,
			nodeId: "hel-1",
			database,
			log,
		});

		bus.subscribe((delivery) => void received.push(delivery));

		const { port } = silentNetwork.address() as AddressInfo;

		start(configFor(database.url, `http://127.0.0.1:${port}`), BUILT_WORKER);

		await vi.waitFor(
			() => expect(log.info).toHaveBeenCalledWith(expect.anything(), "syncThread.ready"),
			10_000,
		);
	});

	afterEach(async () => {
		await thread?.kill();
		silentNetwork.closeAllConnections();
		silentNetwork.close();
		await bus.close();
		await database.destroy();
	});

	it("handles a published change and announces the result to every node", async () => {
		thread?.control.publish({ space: PERSONAL, author: ALICE, puts: [], deletes: [] });

		await vi.waitFor(() => expect(receivedOf("user")).toHaveLength(1), 5_000);

		expect(receivedOf("user")[0]).toMatchObject({
			origin: "hel-1:sync",
			local: false,
			message: { did: ALICE },
		});
	});

	it("announces a deleted Space and tells the main thread", async () => {
		thread?.control.notifySpaceDeleted(CHANNEL);

		await vi.waitFor(() => expect(calls.spaceDeleted).toHaveBeenCalledWith(CHANNEL), 5_000);
		await vi.waitFor(() => expect(receivedOf("channelChanged")).toHaveLength(1), 5_000);

		expect(receivedOf("channelChanged")[0]?.message).toMatchObject({
			community: COMMUNITY,
			space: CHANNEL,
			event: "delete",
		});
	});

	it("hands over a write that's still waiting when it stops", async () => {
		const hint = { rev: "3rev1", trigger: "clientHint", notifiedAt: 1_000 } as const;

		thread?.control.notifyWrite(CHANNEL, ALICE, hint);
		await thread?.stop();

		await vi.waitFor(() => expect(receivedOf("syncHint")).toHaveLength(1), 5_000);

		expect(receivedOf("syncHint")[0]?.message).toEqual({
			t: "syncHint",
			space: CHANNEL,
			author: ALICE,
			hint,
		});

		expect(log.warn).not.toHaveBeenCalledWith(expect.anything(), "syncThread.stopFailed");
		expect(onDied).not.toHaveBeenCalled();
	});
});
