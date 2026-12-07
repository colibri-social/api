import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RegistrationView } from "../client.js";
import type { ServerFrame } from "../events.js";
import { MemoryBridgeStore } from "../store.js";
import type { Bridge } from "./index.js";
import {
	CHANNEL,
	COMMUNITY,
	FakeConnector,
	fakeClient,
	GUILD,
	MEMBER,
	messageView,
	REGISTRATION,
	ROOM,
	registration,
	startTestBridge,
	THREAD,
	threadFrame,
	threadView,
} from "./test-helpers.js";

let connector: FakeConnector;
let client: ReturnType<typeof fakeClient>;
let bridge: Bridge;
let deliver: (frame: ServerFrame) => void;
let subscribed: string[];
let current: RegistrationView[];
let store: MemoryBridgeStore;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-24T01:00:00.000Z") });
	connector = new FakeConnector();
	current = [registration()];
	client = fakeClient(() => current);
	subscribed = [];
	store = new MemoryBridgeStore();

	bridge = await startTestBridge({
		client,
		connector,
		store,
		onFrame: (frame) => {
			deliver = frame;
		},
		onChannels: (channels) => {
			subscribed = channels;
		},
	});
});

afterEach(() => {
	vi.useRealTimers();
});

const inboundMessage = (id: string, markdown: string, extra: Record<string, unknown> = {}) => {
	return connector.context?.emit({
		type: "message",
		remoteSpace: GUILD,
		remoteRoom: ROOM,
		id,
		author: { id: "alice-1", name: "Alice" },
		markdown,
		...extra,
	});
};

const relayed = async (id: string) => {
	inboundMessage(id, "anchor");
	await bridge.idle();

	const call = client.postMessage.mock.results.at(-1)?.value as Promise<{ rkey: string }>;

	return (await call).rkey;
};

describe("threads", () => {
	it("opens a thread on its first message, anchored on the message it grew from", async () => {
		const anchor = await relayed("m1");

		inboundMessage("m2", "first", { thread: { id: "t1", name: "Plans", anchor: "m1" } });
		inboundMessage("m3", "second", { thread: { id: "t1", name: "Plans", anchor: "m1" } });
		await bridge.idle();

		expect(client.createThread).toHaveBeenCalledTimes(1);

		expect(client.createThread).toHaveBeenCalledWith(
			expect.objectContaining({
				channel: CHANNEL,
				name: "Plans",
				anchor: { did: COMMUNITY, rkey: anchor },
				remoteThread: "t1",
			}),
		);

		expect(client.postMessage).toHaveBeenLastCalledWith(
			expect.objectContaining({ channel: THREAD, text: "second" }),
		);

		expect(subscribed).toEqual([CHANNEL, THREAD]);
	});

	it("drops a message in a thread it has never seen opened", async () => {
		inboundMessage("m1", "lost", { remoteThread: "t9" });
		await bridge.idle();

		expect(client.postMessage).not.toHaveBeenCalled();
	});

	it("renames and deletes the threads it opened", async () => {
		connector.context?.emit({
			type: "threadCreate",
			remoteSpace: GUILD,
			remoteRoom: ROOM,
			id: "t1",
			name: "Plans",
			author: { id: "alice-1", name: "Alice" },
		});

		connector.context?.emit({
			type: "threadUpdate",
			remoteSpace: GUILD,
			remoteRoom: ROOM,
			id: "t1",
			name: "Better plans",
		});

		connector.context?.emit({
			type: "threadDelete",
			remoteSpace: GUILD,
			remoteRoom: ROOM,
			id: "t1",
		});

		await bridge.idle();

		expect(client.updateThread).toHaveBeenCalledWith(
			expect.objectContaining({ thread: THREAD, name: "Better plans" }),
		);

		expect(client.deleteThread).toHaveBeenCalledWith(expect.objectContaining({ thread: THREAD }));
		expect(subscribed).toEqual([CHANNEL]);
	});

	it("opens a Colibri thread on the other service and sends what was already in it", async () => {
		deliver({
			$type: "social.colibri.beta.sync.defs#messageEvent",
			event: "create",
			channel: CHANNEL,
			message: messageView(),
		});

		await bridge.idle();

		client.listMessages.mockResolvedValueOnce({
			messages: [
				messageView({ rkey: "3lkmsg0000002", channel: THREAD, text: "early", facets: [] }),
			],
		});

		deliver(
			threadFrame("create", {
				channel: CHANNEL,
				thread: threadView({
					anchor: { space: CHANNEL, did: MEMBER, rkey: "3lkmsg0000001" },
				}),
			}),
		);

		await bridge.idle();

		expect(connector.threads).toEqual([
			{ remoteSpace: GUILD, remoteRoom: ROOM, name: "Plans", anchor: "remote-1" },
		]);

		expect(connector.sent.at(-1)).toMatchObject({
			remoteThread: "remote-thread-1",
			markdown: "early",
		});

		expect(subscribed).toEqual([CHANNEL, THREAD]);
	});

	it("leaves private threads and its own threads alone, and archives deleted ones", async () => {
		deliver(threadFrame("create", { channel: CHANNEL, thread: threadView({ private: true }) }));
		await bridge.idle();
		expect(connector.threads).toEqual([]);

		inboundMessage("m1", "hi", { thread: { id: "t1", name: "Plans" } });
		await bridge.idle();
		deliver(threadFrame("create", { channel: CHANNEL, thread: threadView() }));
		deliver(threadFrame("delete", { space: THREAD }));
		await bridge.idle();

		expect(connector.threads).toEqual([]);

		expect(connector.archived).toEqual([
			{ remoteSpace: GUILD, remoteRoom: ROOM, remoteThread: "t1", id: "t1" },
		]);
	});
});

describe("mentions", () => {
	it("turns remote references into channel and person mentions", async () => {
		inboundMessage(
			"m1",
			"[@Bob](bridge:user/bob-1) see [#general](bridge:room/room-1) [#x](bridge:room/9)",
		);

		await bridge.idle();

		const input = client.postMessage.mock.calls[0]?.[0];

		expect(input?.text).toBe("@Bob see #general #x");

		expect(input?.facets?.map((facet) => facet.features[0])).toEqual([
			{
				$type: "social.colibri.beta.richtext.facet#bridgedMention",
				registration: REGISTRATION,
				platform: "test",
				remoteId: "bob-1",
			},
			{ $type: "social.colibri.beta.richtext.facet#channel", channel: "3lkchannel001" },
		]);
	});

	it("turns links to channels in the bridged Space into channel mentions", async () => {
		const voice = `https://colibri.social/app/c/${COMMUNITY}/social.colibri.beta.channel.voice/3lkvoice`;

		const other =
			"https://colibri.social/app/c/did:plc:other/social.colibri.beta.channel.text/3lkx";

		inboundMessage("m1", `join ${voice} or ${other}`);
		await bridge.idle();

		expect(
			client.postMessage.mock.calls[0]?.[0]?.facets?.map((facet) => facet.features[0]),
		).toEqual([
			{ $type: "social.colibri.beta.richtext.facet#channel", channel: "3lkvoice" },
			{ $type: "social.colibri.beta.richtext.facet#link", uri: other },
		]);

		connector.context?.emit({
			type: "messageEdit",
			remoteSpace: GUILD,
			remoteRoom: ROOM,
			id: "m1",
			markdown: `now ${voice}`,
		});

		await bridge.idle();

		expect(
			client.editMessage.mock.calls[0]?.[0]?.facets?.map((facet) => facet.features[0]),
		).toEqual([{ $type: "social.colibri.beta.richtext.facet#channel", channel: "3lkvoice" }]);
	});

	it("sends mentions of bridged people and linked channels as references", async () => {
		deliver({
			$type: "social.colibri.beta.sync.defs#messageEvent",
			event: "create",
			channel: CHANNEL,
			message: messageView({
				text: "@Bob in #general",
				facets: [
					{
						index: { byteStart: 0, byteEnd: 4 },
						features: [
							{
								$type: "social.colibri.beta.richtext.facet#bridgedMention",
								registration: REGISTRATION,
								platform: "test",
								remoteId: "bob-1",
							},
						],
					},
					{
						index: { byteStart: 8, byteEnd: 16 },
						features: [
							{ $type: "social.colibri.beta.richtext.facet#channel", channel: "3lkchannel001" },
						],
					},
				],
			}),
		});

		await bridge.idle();

		expect(connector.sent[0]?.markdown).toBe(
			"[@Bob](bridge:user/bob-1) in [#general](bridge:room/room-1)",
		);
	});

	it("turns time references into time facets", async () => {
		inboundMessage("m1", "meet [noon](bridge:time/1700000000:time-short)");
		await bridge.idle();

		const input = client.postMessage.mock.calls[0]?.[0];

		expect(input?.text).toBe("meet noon");

		expect(input?.facets).toMatchObject([
			{
				index: { byteStart: 5, byteEnd: 9 },
				features: [
					{
						$type: "social.colibri.beta.richtext.facet#time",
						datetime: "2023-11-14T22:13:20.000Z",
						style: "time-short",
					},
				],
			},
		]);
	});

	it("drops time references it cannot read", async () => {
		inboundMessage("m1", "meet [noon](bridge:time/1700000000:fortnightly)");
		await bridge.idle();

		const input = client.postMessage.mock.calls[0]?.[0];

		expect(input?.text).toBe("meet noon");
		expect(input?.facets ?? []).toEqual([]);
	});

	it("sends time facets as time references", async () => {
		deliver({
			$type: "social.colibri.beta.sync.defs#messageEvent",
			event: "create",
			channel: CHANNEL,
			message: messageView({
				text: "meet in 3 hours or at 4 PM",
				facets: [
					{
						index: { byteStart: 5, byteEnd: 15 },
						features: [
							{
								$type: "social.colibri.beta.richtext.facet#time",
								datetime: "2023-11-14T22:13:20.500Z",
							},
						],
					},
					{
						index: { byteStart: 22, byteEnd: 26 },
						features: [
							{
								$type: "social.colibri.beta.richtext.facet#time",
								datetime: "2023-11-14T16:00:00.000Z",
								style: "time-short",
							},
						],
					},
				],
			}),
		});

		await bridge.idle();

		expect(connector.sent[0]?.markdown).toBe(
			"meet [in 3 hours](bridge:time/1700000000:relative) or at [4 PM](bridge:time/1699977600:time-short)",
		);
	});
});
