import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { BroadcastChannel } from "node:worker_threads";
import { createServer as createXrpcServer } from "@atproto/xrpc-server";
import { SecretBox } from "@colibri-social/community";
import { COLLECTIONS, communitySpaces } from "@colibri-social/lexicons";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { EventMessage } from "../../src/announce.js";
import { authVerifiers } from "../../src/auth.js";
import { type BusDelivery, type EventBus, postgresBus } from "../../src/bus.js";
import { loadConfig } from "../../src/config.js";
import type { AppContext } from "../../src/context.js";
import { type BaseContext, createBaseContext } from "../../src/context-base.js";
import { registerProtocolRoutes } from "../../src/routes/protocol.js";
import { threadConfigs } from "../../src/sync-thread/config.js";
import { type SyncRunner, threadRunner } from "../../src/sync-thread/runner.js";
import { startSyncThread } from "../../src/sync-thread/thread.js";
import {
	adminPassword,
	createHarness,
	type Harness,
	handleDomain,
	pdsUrl,
	plcUrl,
	type UserFixture,
	unique,
	waitForPds,
} from "./harness.js";

const WORKER = new URL("./crashing-worker.mjs", import.meta.url);
const DEADLINE = { timeout: 20_000, interval: 50 };

describe.skipIf(!process.env.TEST_DATABASE_URL)("sync on its own thread (needs Postgres)", () => {
	let harness: Harness;
	let founder: UserFixture;
	let channel: string;
	let quiet: string;
	let ctx: BaseContext;
	let bus: EventBus<EventMessage>;
	let runner: SyncRunner;
	let http: Server;

	const received: BusDelivery<EventMessage>[] = [];
	const deaths: Error[] = [];

	const write = async (text: string): Promise<void> => {
		await harness.pds.createRecord(founder.session, {
			space: channel,
			collection: COLLECTIONS.message,
			record: { $type: COLLECTIONS.message, text, createdAt: new Date().toISOString() },
		});
	};

	const stored = (text: string) => {
		const { messages } = harness.database.tables;

		return harness.database.db
			.select()
			.from(messages)
			.where(and(eq(messages.space, channel), eq(messages.text, text)));
	};

	const serveNotices = (): void => {
		const appContext = ctx as unknown as AppContext;

		const server = createXrpcServer(undefined, {
			payload: { jsonLimit: 1_000_000 },
			catchall: undefined,
		});

		registerProtocolRoutes({ server, ctx: appContext, auth: authVerifiers(appContext) });
		http.on("request", server.router);
	};

	beforeAll(async () => {
		await waitForPds();
		http = createServer();
		await new Promise<void>((resolve) => http.listen(0, "0.0.0.0", resolve));

		harness = await createHarness();
		founder = await harness.createUser(unique("founder"));

		const provisioned = await harness.provisioner.create({
			name: "Sync thread community",
			creator: founder.did,
		});

		channel = provisioned.channels.text;
		quiet = communitySpaces(provisioned.did).moderation;

		const { port } = http.address() as AddressInfo;
		const key = SecretBox.generateKeyBase64();

		const configs = threadConfigs(
			loadConfig({
				NODE_ENV: "test",
				LOG_LEVEL: "fatal",
				DATABASE_URL: (harness.database as unknown as { url: string }).url,
				DATABASE_MAX_CONNECTIONS: "10",
				SIGNING_KEY: randomBytes(32).toString("hex"),
				CREDENTIAL_ENCRYPTION_KEY: key,
				APPVIEW_DID: "did:web:appview.test",
				PUBLIC_URL: `http://host.docker.internal:${port}`,
				PDS_URL: pdsUrl,
				PDS_ADMIN_PASSWORD: adminPassword,
				PLC_URL: plcUrl,
				COMMUNITY_HANDLE_DOMAIN: handleDomain,
				SYNC_THREAD: "true",
				SYNC_WORKER_THREADS: "4",
			}),
		);

		ctx = await createBaseContext(configs.main, await SecretBox.fromBase64(key));

		serveNotices();

		const credentials = await harness.credentials.load(provisioned.did);

		if (!credentials) throw new Error("the community has no stored credentials");

		await ctx.credentials.store(credentials);

		bus = await postgresBus<EventMessage>({
			url: configs.main.DATABASE_URL,
			nodeId: ctx.nodeId,
			database: ctx.database,
			log: ctx.log,
		});

		bus.subscribe((delivery) => void received.push(delivery));

		runner = threadRunner({
			ctx,
			config: configs.sync,
			onDied: (error) => void deaths.push(error),
			startThread: (options) => startSyncThread({ ...options, entry: WORKER }),
		});

		runner.start();

		const { spaces } = harness.database.tables;

		for (const { uri } of await harness.database.db.select({ uri: spaces.uri }).from(spaces)) {
			ctx.sync.sweepNewSpace(uri);
		}

		await vi.waitFor(async () => {
			const authz = await harness.loader.authz(provisioned.did, founder.did);

			expect(authz.isOwner || authz.roles.length > 0).toBe(true);
			expect(await harness.loader.channel(channel)).not.toBeNull();
		}, DEADLINE);
	});

	afterAll(async () => {
		runner?.kill();
		http?.close();
		await bus?.close();
		await ctx?.database.close();
		await harness?.close();
	});

	it("stores and announces a message from a signed repo", async () => {
		await write("first, through the thread");

		await expect.poll(() => stored("first, through the thread"), DEADLINE).toHaveLength(1);

		await expect
			.poll(() => received.filter(({ message }) => message.t === "message"), DEADLINE)
			.toHaveLength(1);

		const announced = received.find(({ message }) => message.t === "message");

		expect(announced).toMatchObject({ origin: `${ctx.nodeId}:sync`, local: false });
		expect(ctx.syncEngine.queueStats).toEqual({ pending: 0, running: 0 });
	});

	it("syncs a second message as soon as the host reports it", async () => {
		await write("reported by the host");

		await expect
			.poll(() => stored("reported by the host"), { timeout: 5_000, interval: 50 })
			.toHaveLength(1);
	});

	it("syncs a write that arrives around a crash", async () => {
		const crash = new BroadcastChannel("crash-sync-worker");
		const restarting = vi.spyOn(ctx.log, "error");

		crash.postMessage("now");
		await write("written during a crash");

		await expect.poll(() => stored("written during a crash"), DEADLINE).toHaveLength(1);

		expect(restarting).toHaveBeenCalledWith(
			expect.objectContaining({
				err: expect.objectContaining({ message: "the sync thread exited with code 1" }),
			}),
			"syncThread.restarting",
		);

		expect(deaths).toEqual([]);
		crash.close();
	});

	it("syncs again after it was stopped and started", async () => {
		await runner.stop();
		await write("second, while no thread runs");

		await new Promise((resolve) => setTimeout(resolve, 1_000));

		expect(await stored("second, while no thread runs")).toHaveLength(0);

		runner.start();

		await expect.poll(() => stored("second, while no thread runs"), DEADLINE).toHaveLength(1);

		expect(deaths).toEqual([]);
	});

	it("renews a quiet Space whose notice arrives around a crash", async () => {
		const { notifyRegistrations, spaces } = harness.database.tables;
		const crash = new BroadcastChannel("crash-sync-worker");
		const log = vi.spyOn(ctx.log, "info");
		const lapsed = new Date(Date.now() - 2 * 60 * 60_000).toISOString();

		await runner.stop();

		await harness.database.db.update(notifyRegistrations).set({ expiresAt: lapsed });

		const listedLast = await harness.database.db
			.delete(spaces)
			.where(eq(spaces.uri, quiet))
			.returning();

		await harness.database.db.insert(spaces).values(listedLast);

		log.mockClear();
		runner.start();

		await vi.waitFor(() => {
			expect(log).toHaveBeenCalledWith(expect.anything(), "syncThread.ready");
		}, DEADLINE);

		const expiry = async () => {
			const [row] = await harness.database.db
				.select()
				.from(notifyRegistrations)
				.where(eq(notifyRegistrations.space, quiet));

			return Date.parse(String(row?.expiresAt));
		};

		expect(await expiry()).toBeLessThan(Date.now());

		crash.postMessage("now");
		ctx.sync.renewLapsedRegistration(quiet, "3zzzzzzzzzzzz");

		await expect.poll(expiry, { timeout: 12_000, interval: 50 }).toBeGreaterThan(Date.now());
		crash.close();
	});
});
