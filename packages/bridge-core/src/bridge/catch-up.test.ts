import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ColibriRequestError, type MessageView } from "../client.js";
import type { EventStreamOptions } from "../events.js";
import { MemoryBridgeStore } from "../store.js";
import type { Bridge } from "./index.js";
import {
	CHANNEL,
	COMMUNITY,
	FakeConnector,
	fakeClient,
	MEMBER,
	messageView,
	REGISTRATION,
	registration,
	startTestBridge,
	THREAD,
	threadView,
} from "./test-helpers.js";
import { tidMillis } from "./tid.js";

const NOW = Date.parse("2026-09-24T01:00:00.000Z");
const MINUTE = 60_000;
const ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";
const OTHER_MEMBER = "did:plc:otherxxxxxxxxxxxxxxxxxxxxxx";

let connector: FakeConnector;
let client: ReturnType<typeof fakeClient>;
let store: MemoryBridgeStore;
let stream: EventStreamOptions;
let bridge: Bridge;
let listed: Record<string, MessageView[]>;

const tid = (at: number): string => {
	let value = (BigInt(at) * 1000n) << 10n;
	let encoded = "";

	for (let index = 0; index < 13; index++) {
		encoded = ALPHABET[Number(value % 32n)] + encoded;
		value /= 32n;
	}

	return encoded;
};

const sentAt = (minutes: number, overrides: Record<string, unknown> = {}): MessageView => {
	const at = NOW + minutes * MINUTE;

	return messageView({
		rkey: tid(at),
		text: `at ${minutes}`,
		facets: [],
		createdAt: new Date(at).toISOString(),
		...overrides,
	});
};

const map = (message: MessageView, remoteId: string) => {
	return store.put({
		registration: `${COMMUNITY} ${REGISTRATION}`,
		channel: CHANNEL,
		kind: "message",
		remoteId,
		rkey: `${CHANNEL} ${message.author.did} ${message.rkey}`,
		origin: "colibri",
	});
};

const reconnect = async () => {
	stream.onClose?.("closed with 1006");
	vi.setSystemTime(NOW + 30 * MINUTE);
	stream.onOpen?.();
	await bridge.idle();
};

const sent = () => {
	return connector.sent.map(({ markdown }) => markdown);
};

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: NOW });
	connector = new FakeConnector();
	client = fakeClient(() => [registration()]);
	store = new MemoryBridgeStore();
	listed = {};

	client.listMessages.mockImplementation(async (channel) => ({
		messages: [...(listed[channel] ?? [])].reverse(),
	}));

	bridge = await startTestBridge({
		client,
		connector,
		store,
		onStream: (options) => {
			stream = options;
		},
	});

	stream.onOpen?.();
	await bridge.idle();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("catching up after a reconnect", () => {
	it("reads the time out of a record key", () => {
		expect(tidMillis(tid(NOW))).toBe(NOW);
		expect(tidMillis("not-a-tid")).toBeNull();
	});

	it("skips the first connection of a new bridge", () => {
		expect(client.listMessages).not.toHaveBeenCalled();
	});

	it("sends missed messages oldest first and skips older and relayed ones", async () => {
		const relayed = sentAt(-0.5);

		await map(relayed, "remote-relayed");
		listed[CHANNEL] = [sentAt(-10), relayed, sentAt(5), sentAt(10)];
		await reconnect();

		expect(sent()).toEqual(["at 5", "at 10"]);

		await reconnect();
		expect(sent()).toEqual(["at 5", "at 10"]);
	});

	it("reads further pages until it reaches the window", async () => {
		client.listMessages.mockImplementation(async (_channel, options) =>
			options?.cursor
				? { messages: [sentAt(5), sentAt(-10)], cursor: "older" }
				: { messages: [sentAt(10)], cursor: "next" },
		);

		await reconnect();

		expect(sent()).toEqual(["at 5", "at 10"]);
		expect(client.listMessages).toHaveBeenCalledTimes(2);
	});

	it("applies edits made while it was disconnected", async () => {
		const edited = sentAt(-0.5, {
			text: "new text",
			updatedAt: new Date(NOW + 5 * MINUTE).toISOString(),
		});

		await map(edited, "remote-edited");
		listed[CHANNEL] = [edited];
		await reconnect();

		expect(connector.edits).toEqual([{ id: "remote-edited", markdown: "new text" }]);
		expect(connector.sent).toEqual([]);
	});

	it("adds and removes reactions", async () => {
		const reacted = sentAt(-0.5, {
			reactions: [{ emoji: "👍", count: 1, reactors: [MEMBER] }],
		});

		const key = `${COMMUNITY} ${REGISTRATION} remote-reacted 🎉`;

		await map(reacted, "remote-reacted");
		await store.addReactor(key, OTHER_MEMBER);
		listed[CHANNEL] = [reacted];
		await reconnect();
		await reconnect();

		expect(connector.reactions.map(({ event, reaction }) => [event, reaction.emoji])).toEqual([
			["add", "👍"],
			["remove", "🎉"],
		]);
	});

	it("deletes messages that are gone from the channel", async () => {
		await map(sentAt(-0.5), "remote-gone");
		await map(sentAt(-10), "remote-old");
		await reconnect();

		expect(connector.deletes).toEqual(["remote-gone"]);
	});

	it("keeps a message that shows up in the second look", async () => {
		const late = sentAt(-0.5);

		await map(late, "remote-late");
		client.listMessages.mockResolvedValueOnce({ messages: [] });
		listed[CHANNEL] = [late];
		await reconnect();

		expect(client.listMessages).toHaveBeenCalledTimes(2);
		expect(connector.deletes).toEqual([]);
	});

	it("deletes nothing when the list is partial", async () => {
		await map(sentAt(-0.5), "remote-hidden");
		client.listMessages.mockResolvedValue({ messages: [], unavailableAuthors: [MEMBER] });
		await reconnect();

		expect(connector.deletes).toEqual([]);
	});

	it("opens missed threads and sends their messages once", async () => {
		const created = new Date(NOW + 5 * MINUTE).toISOString();

		client.listThreads.mockResolvedValue({
			threads: [threadView({ createdAt: created, lastActivityAt: created })],
		});

		listed[THREAD] = [sentAt(6, { channel: THREAD })];
		await reconnect();
		await reconnect();

		expect(connector.threads).toHaveLength(1);
		expect(sent()).toEqual(["at 6"]);
	});

	it("covers the same window again when a channel could not be read", async () => {
		client.listMessages.mockRejectedValue(new ColibriRequestError(503, "Down", "down", null));
		await reconnect();

		client.listMessages.mockResolvedValue({ messages: [sentAt(5)] });
		stream.onClose?.("closed again");
		vi.setSystemTime(NOW + 60 * MINUTE);
		stream.onOpen?.();
		await bridge.idle();

		expect(sent()).toEqual(["at 5"]);
	});

	it("doesn't catch up when the stream moves to another node", async () => {
		stream.onOpen?.();
		await bridge.idle();

		expect(client.listMessages).not.toHaveBeenCalled();
	});
});
