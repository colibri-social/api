import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ColibriRequestError } from "../client.js";
import type { InboundEvent } from "../connector.js";
import { type BridgeStore, MemoryBridgeStore, SqliteBridgeStore } from "../store.js";
import type { Bridge } from "./index.js";
import {
	FakeConnector,
	fakeClient,
	GUILD,
	ROOM,
	registration,
	startTestBridge,
} from "./test-helpers.js";

const NOW = new Date("2026-09-24T01:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

let connector: FakeConnector;
let client: ReturnType<typeof fakeClient>;
let store: BridgeStore;
let bridge: Bridge;
let down: boolean;
let sleeps: number[];
let onSleep: () => Promise<void>;

const unreachable = () => {
	return new ColibriRequestError(503, "Unreachable", "fetch failed", null);
};

const refuseWhileDown = (target: ReturnType<typeof fakeClient>) => {
	for (const method of [
		target.getConfiguration,
		target.postMessage,
		target.editMessage,
		target.addReaction,
	]) {
		const answer = method.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;

		(method as ReturnType<typeof vi.fn>).mockImplementation(async (...args: unknown[]) => {
			if (down) throw unreachable();

			return answer(...args);
		});
	}
};

const start = () => {
	return startTestBridge({
		client,
		connector,
		store,
		sleep: async (ms) => {
			sleeps.push(ms);
			await onSleep();
		},
	});
};

const emit = (event: Record<string, unknown>) => {
	connector.context?.emit({
		remoteSpace: GUILD,
		remoteRoom: ROOM,
		...event,
	} as InboundEvent);
};

const message = (id: string) => {
	emit({ type: "message", id, author: { id: "alice-1", name: "Alice" }, markdown: id });
};

const posted = () => {
	return client.postMessage.mock.calls.map(([input]) => input.remoteMessage);
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"], now: NOW });
	connector = new FakeConnector();
	client = fakeClient(() => [registration()]);
	store = new MemoryBridgeStore();
	down = false;
	sleeps = [];
	onSleep = async () => {};
	refuseWhileDown(client);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("inbound events during an AppView outage", () => {
	it("delivers a message, its edit and a reaction in order once the AppView is back", async () => {
		bridge = await start();
		down = true;

		onSleep = async () => {
			if (sleeps.length >= 20) down = false;
		};

		message("m1");
		emit({ type: "messageEdit", id: "m1", markdown: "edited" });

		emit({
			type: "reactionAdd",
			messageId: "m1",
			author: { id: "bob-1", name: "Bob" },
			emoji: "👍",
		});

		expect(bridge.health().pendingEvents).toBe(3);
		await bridge.idle();

		expect(sleeps).toHaveLength(20);
		expect(Math.max(...sleeps)).toBe(60_000);
		expect(client.postMessage).toHaveBeenCalledTimes(21);
		expect(client.editMessage).toHaveBeenCalledTimes(1);
		expect(client.addReaction).toHaveBeenCalledTimes(1);

		expect(client.editMessage.mock.invocationCallOrder[0]).toBeLessThan(
			client.addReaction.mock.invocationCallOrder[0] ?? 0,
		);

		expect(await store.pending()).toEqual([]);
		expect(bridge.health().pendingEvents).toBe(0);
	});

	it("stops during an outage and replays from disk after a restart", async () => {
		const directory = mkdtempSync(join(tmpdir(), "bridge-outbox-"));
		const path = join(directory, "bridge.sqlite");

		store = new SqliteBridgeStore(path);
		bridge = await start();
		down = true;
		onSleep = () => new Promise(() => {});

		message("m1");
		message("m2");
		await vi.waitFor(() => expect(sleeps).toHaveLength(1));
		await bridge.stop();
		await store.close();

		store = new SqliteBridgeStore(path);
		expect(await store.pending()).toHaveLength(2);

		down = false;
		client.postMessage.mockClear();
		bridge = await start();
		message("m3");
		await bridge.idle();

		expect(posted()).toEqual(["m1", "m2", "m3"]);
		expect(await store.pending()).toEqual([]);
		await store.close();
		rmSync(directory, { recursive: true, force: true });
	});

	it("drops events older than 24 hours", async () => {
		bridge = await start();
		down = true;

		onSleep = async () => {
			vi.setSystemTime(NOW.getTime() + DAY_MS + 1000);
			down = false;
		};

		message("old");
		await bridge.idle();
		message("new");
		await bridge.idle();

		expect(posted()).toEqual(["old", "new"]);
		expect(await store.pending()).toEqual([]);
		expect(sleeps).toHaveLength(1);
	});

	it("gives up on an event the running AppView keeps failing", async () => {
		bridge = await start();

		client.postMessage.mockImplementation(async ({ remoteMessage }) => {
			if (remoteMessage === "bad") throw new ColibriRequestError(500, "Internal", "no", null);

			return { rkey: "3lkposted0001" };
		});

		message("bad");
		message("good");
		await bridge.idle();

		expect(posted()).toEqual(["bad", "bad", "bad", "bad", "good"]);
		expect(await store.pending()).toEqual([]);
	});

	it("doesn't retry an event the AppView rejects", async () => {
		bridge = await start();
		client.postMessage.mockRejectedValueOnce(new ColibriRequestError(400, "Invalid", "no", null));

		message("bad");
		message("good");
		await bridge.idle();

		expect(posted()).toEqual(["bad", "good"]);
		expect(await store.pending()).toEqual([]);
	});

	it("holds events that arrive before the first configuration", async () => {
		down = true;

		onSleep = async () => {
			if (sleeps.length === 1) message("early");
			else down = false;
		};

		bridge = await start();
		await bridge.idle();

		expect(posted()).toEqual(["early"]);
	});
});
