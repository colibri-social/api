import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ColibriClient, ColibriRequestError, type RegistrationView } from "../client.js";
import type { EventStreamOptions, ServerFrame } from "../events.js";
import { MemoryBridgeStore } from "../store.js";
import { Bridge } from "./index.js";
import {
	CHANNEL,
	COMMUNITY,
	FakeConnector,
	fakeClient,
	GUILD,
	REGISTRATION,
	ROOM,
	registration,
	startTestBridge,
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

describe("configuration", () => {
	it("subscribes to linked channels and reports the connector's rooms", () => {
		expect(subscribed).toEqual([CHANNEL]);

		expect(client.putRemoteRooms).toHaveBeenCalledWith(
			{ community: COMMUNITY, registration: REGISTRATION },
			[{ id: ROOM, name: "general" }],
		);
	});

	it("reports which rooms the bridge lacks permissions in", async () => {
		vi.spyOn(connector, "listRooms").mockResolvedValue([
			{ id: ROOM, name: "general", access: "noHistory" },
		]);

		connector.context?.emit({ type: "roomsChanged", remoteSpace: GUILD });
		await bridge.idle();

		expect(client.putRemoteRooms).toHaveBeenLastCalledWith(
			{ community: COMMUNITY, registration: REGISTRATION },
			[{ id: ROOM, name: "general", access: "noHistory" }],
		);
	});

	it("reloads when the AppView says a registration changed", async () => {
		current = [registration({ links: [] })];
		deliver({ $type: "social.colibri.beta.sync.defs#bridgeEvent", event: "update" });
		await bridge.idle();

		expect(client.getConfiguration).toHaveBeenCalledTimes(2);
		expect(subscribed).toEqual([]);
	});

	it("reloads again when a change arrives during a reload", async () => {
		let release = () => {};

		const held = new Promise<void>((resolve) => {
			release = resolve;
		});

		client.getConfiguration.mockImplementationOnce(async () => {
			await held;

			return [registration()];
		});

		deliver({ $type: "social.colibri.beta.sync.defs#bridgeEvent", event: "update" });
		current = [registration({ links: [] })];
		deliver({ $type: "social.colibri.beta.sync.defs#bridgeEvent", event: "update" });
		release();
		await bridge.idle();

		expect(client.getConfiguration).toHaveBeenCalledTimes(3);
		expect(subscribed).toEqual([]);
	});

	it("finishes loading while a room list is still on its way", async () => {
		let release = () => {};

		const held = new Promise<void>((resolve) => {
			release = resolve;
		});

		client.putRemoteRooms.mockImplementationOnce(async () => {
			await held;
		});

		current = [registration({ links: [] })];
		await bridge.refresh();

		expect(subscribed).toEqual([]);
		expect(client.putRemoteRooms).toHaveBeenCalledTimes(2);

		release();
		await bridge.idle();
	});

	it("pushes a room list again when the rooms change during a push", async () => {
		let release = () => {};

		const held = new Promise<void>((resolve) => {
			release = resolve;
		});

		client.putRemoteRooms.mockImplementationOnce(async () => {
			await held;
		});

		connector.context?.emit({ type: "roomsChanged", remoteSpace: GUILD });
		connector.context?.emit({ type: "roomsChanged", remoteSpace: GUILD });
		connector.context?.emit({ type: "roomsChanged", remoteSpace: GUILD });
		release();
		await bridge.idle();

		expect(client.putRemoteRooms).toHaveBeenCalledTimes(3);
	});

	it("reloads until a new registration shows up", async () => {
		const added = registration({ id: "3lkregnew0001" });

		client.getConfiguration.mockResolvedValueOnce([registration()]);
		current = [registration(), added];

		deliver({
			$type: "social.colibri.beta.sync.defs#bridgeEvent",
			event: "update",
			community: COMMUNITY,
			registration: added.id,
		});

		await bridge.idle();

		expect(client.getConfiguration).toHaveBeenCalledTimes(3);

		expect(client.putRemoteRooms).toHaveBeenCalledWith(
			{ community: COMMUNITY, registration: added.id },
			[{ id: ROOM, name: "general" }],
		);
	});

	it("gives up on a registration that never shows up", async () => {
		const warn = vi.fn();

		const watching = new Bridge({
			client: client as unknown as ColibriClient,
			connector: new FakeConnector(),
			store: new MemoryBridgeStore(),
			sleep: async () => {},
			log: { debug: () => {}, info: () => {}, warn, error: () => {} },
			createEventStream: (options: EventStreamOptions) => {
				deliver = options.onFrame;

				return { start: () => {}, stop: () => {}, setChannels: () => {} };
			},
		});

		await watching.start();
		client.getConfiguration.mockClear();

		deliver({
			$type: "social.colibri.beta.sync.defs#bridgeEvent",
			event: "update",
			community: COMMUNITY,
			registration: "3lkregmissing",
		});

		await watching.idle();

		expect(client.getConfiguration).toHaveBeenCalledTimes(6);

		expect(warn).toHaveBeenCalledWith(
			expect.objectContaining({ registration: "3lkregmissing", attempts: 6 }),
			"bridge.registration.notVisible",
		);
	});

	it("keeps trying to load its configuration until the AppView answers", async () => {
		const later = fakeClient(() => [registration()]);

		later.getConfiguration
			.mockRejectedValueOnce(new Error("connect ECONNREFUSED"))
			.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));

		const retrying = new Bridge({
			client: later as unknown as ColibriClient,
			connector: new FakeConnector(),
			store: new MemoryBridgeStore(),
			sleep: async () => {},
			createEventStream: () => ({ start: () => {}, stop: () => {}, setChannels: () => {} }),
		});

		await retrying.start();

		expect(later.getConfiguration).toHaveBeenCalledTimes(3);
		expect(later.putRemoteRooms).toHaveBeenCalled();
	});

	it("purges what it stored for a registration that was revoked", async () => {
		inboundMessage("m1", "hello");
		await bridge.idle();
		expect(await store.registrations()).toEqual([`${COMMUNITY} ${REGISTRATION}`]);

		current = [];
		await bridge.refresh();

		expect(await store.registrations()).toEqual([]);
	});

	it("revokes its registrations for a remote space that removed it", async () => {
		client.leave.mockImplementation(async () => {
			current = [];
		});

		connector.context?.emit({ type: "spaceLeft", remoteSpace: GUILD });
		await vi.waitFor(() => expect(subscribed).toEqual([]));

		expect(client.leave).toHaveBeenCalledWith({
			community: COMMUNITY,
			registration: REGISTRATION,
		});
	});

	it("lists the communities a remote space is connected to", async () => {
		const other = "did:plc:otherxxxxxxxxxxxxxxxxxxxxxxx";

		current = [
			registration({ communityName: "Birds" }),
			registration({ community: other, id: "3lkbridgebbbb", links: [] }),
		];

		await bridge.refresh();

		expect(connector.context?.connections(GUILD)).toEqual([
			{ community: COMMUNITY, communityName: "Birds", registration: REGISTRATION },
			{ community: other, registration: "3lkbridgebbbb" },
		]);
	});

	it("disconnects only the picked community when the remote side asks", async () => {
		const other = "did:plc:otherxxxxxxxxxxxxxxxxxxxxxxx";

		current = [registration(), registration({ community: other, id: "3lkbridgebbbb" })];
		await bridge.refresh();

		const left = await connector.context?.disconnect(GUILD, other);

		expect(left).toBe(1);
		expect(client.leave).toHaveBeenCalledTimes(1);
		expect(client.leave).toHaveBeenCalledWith({ community: other, registration: "3lkbridgebbbb" });
	});

	it("disconnects every community of the remote space without a pick", async () => {
		const other = "did:plc:otherxxxxxxxxxxxxxxxxxxxxxxx";

		current = [registration(), registration({ community: other, id: "3lkbridgebbbb" })];
		await bridge.refresh();

		expect(await connector.context?.disconnect(GUILD)).toBe(2);
		expect(client.leave).toHaveBeenCalledTimes(2);
	});

	it("reports nothing to disconnect for an unknown community", async () => {
		expect(await connector.context?.disconnect(GUILD, "did:plc:nobodyxxxxxxxxxxxxxxxxxxxxx")).toBe(
			0,
		);

		expect(client.leave).not.toHaveBeenCalled();
	});

	it("treats a registration revoked in the meantime as disconnected", async () => {
		client.leave.mockRejectedValueOnce(
			new ColibriRequestError(400, "RegistrationNotFound", "gone", null),
		);

		await expect(connector.context?.disconnect(GUILD)).resolves.toBe(1);
	});

	it("ignores registrations for other platforms", async () => {
		current = [registration({ platform: "elsewhere" })];
		await bridge.refresh();

		expect(subscribed).toEqual([]);
	});

	it("follows a registration installed by address", async () => {
		current = [registration({ platform: "external" })];
		await bridge.refresh();

		expect(subscribed).toEqual([CHANNEL]);
	});
});

describe("metrics", () => {
	const watched = async () => {
		const metrics = { count: vi.fn(), record: vi.fn() };
		const watchedClient = fakeClient(() => current);
		const watchedConnector = new FakeConnector();
		let open = () => {};

		const instance = new Bridge({
			client: watchedClient as unknown as ColibriClient,
			connector: watchedConnector,
			store: new MemoryBridgeStore(),
			metrics,
			sleep: async () => {},
			maxRetries: 0,
			createEventStream: (options: EventStreamOptions) => {
				open = () => options.onOpen?.();

				return { start: () => {}, stop: () => {}, setChannels: () => {} };
			},
		});

		await instance.start();

		return { instance, metrics, watchedClient, watchedConnector, open };
	};

	it("counts relayed messages by outcome and records load time", async () => {
		const { instance, metrics, watchedClient, watchedConnector } = await watched();

		watchedClient.postMessage.mockRejectedValueOnce(new Error("boom"));

		const emit = (id: string) => {
			watchedConnector.context?.emit({
				type: "message",
				remoteSpace: GUILD,
				remoteRoom: ROOM,
				id,
				author: { id: "alice-1", name: "Alice" },
				markdown: "hi",
			});
		};

		emit("m1");
		emit("m2");
		await instance.idle();

		expect(metrics.count).toHaveBeenCalledWith("relays", {
			direction: "inbound",
			action: "message",
			outcome: "failed",
		});

		expect(metrics.count).toHaveBeenCalledWith("relays", {
			direction: "inbound",
			action: "message",
			outcome: "ok",
		});

		expect(metrics.record).toHaveBeenCalledWith("refreshDuration", expect.any(Number));
	});

	it("counts a relay apart from failures when the owner has to sign in again", async () => {
		const { instance, metrics, watchedClient, watchedConnector } = await watched();

		watchedClient.postMessage.mockRejectedValueOnce(
			new ColibriRequestError(400, "CredentialsUnavailable", "sign in again", null),
		);

		watchedConnector.context?.emit({
			type: "message",
			remoteSpace: GUILD,
			remoteRoom: ROOM,
			id: "m1",
			author: { id: "alice-1", name: "Alice" },
			markdown: "hi",
		});

		await instance.idle();

		expect(metrics.count).toHaveBeenCalledWith("relays", {
			direction: "inbound",
			action: "message",
			outcome: "signInNeeded",
		});
	});

	it("reports its health", async () => {
		const { instance, open } = await watched();

		expect(instance.health()).toMatchObject({ streamConnected: false, registrations: 1 });

		open();

		expect(instance.health()).toMatchObject({
			streamConnected: true,
			registrations: 1,
			enabledRegistrations: 1,
			linkedChannels: 1,
		});
	});
});

describe("pairing", () => {
	it("asks the AppView for a code under the connector's platform", async () => {
		const pairing = await connector.context?.pair({ remoteSpace: GUILD, remoteSpaceName: "Guild" });

		expect(pairing?.code).toBe("ABCD2345");

		expect(client.createPairing).toHaveBeenCalledWith({
			platform: "test",
			remoteSpace: GUILD,
			remoteSpaceName: "Guild",
		});
	});
});
