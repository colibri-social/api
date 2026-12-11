import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ColibriRequestError, type RegistrationView } from "../client.js";
import { MemoryBridgeStore } from "../store.js";
import { type Bridge, registrationKey } from "./index.js";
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
let current: RegistrationView[];
let store: MemoryBridgeStore;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-24T01:00:00.000Z") });
	connector = new FakeConnector();
	current = [registration()];
	client = fakeClient(() => current);
	store = new MemoryBridgeStore();

	bridge = await startTestBridge({
		client,
		connector,
		store,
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

describe("from the other service into Colibri", () => {
	it("posts a message with its markdown turned into facets", async () => {
		inboundMessage("m1", "hi **there**");
		await bridge.idle();

		expect(client.postMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				community: COMMUNITY,
				registration: REGISTRATION,
				channel: CHANNEL,
				author: { id: "alice-1", name: "Alice" },
				text: "hi there",
				remoteMessage: "m1",
				facets: [
					expect.objectContaining({
						index: expect.objectContaining({ byteStart: 3, byteEnd: 8 }),
					}),
				],
			}),
		);
	});

	it("posts a replayed message only once", async () => {
		inboundMessage("m1", "once");
		inboundMessage("m1", "once");
		await bridge.idle();

		expect(client.postMessage).toHaveBeenCalledTimes(1);
	});

	it("threads a reply onto the message it answers", async () => {
		inboundMessage("m1", "question");
		inboundMessage("m2", "answer", { replyTo: "m1" });
		await bridge.idle();

		const first = await client.postMessage.mock.results[0]?.value;

		expect(client.postMessage.mock.calls[1]?.[0]).toMatchObject({
			parent: { did: COMMUNITY, rkey: first.rkey },
		});
	});

	it("edits and deletes the messages it posted", async () => {
		inboundMessage("m1", "first");
		await bridge.idle();

		connector.context?.emit({
			type: "messageEdit",
			remoteSpace: GUILD,
			remoteRoom: ROOM,
			id: "m1",
			markdown: "second",
		});

		connector.context?.emit({
			type: "messageDelete",
			remoteSpace: GUILD,
			remoteRoom: ROOM,
			id: "m1",
		});

		await bridge.idle();

		expect(client.editMessage).toHaveBeenCalledWith(expect.objectContaining({ text: "second" }));
		expect(client.deleteMessage).toHaveBeenCalledTimes(1);
	});

	it("forgets a deleted message that is already gone from Colibri", async () => {
		inboundMessage("m1", "first");
		await bridge.idle();

		client.deleteMessage.mockRejectedValueOnce(
			new ColibriRequestError(400, "RecordNotFound", "no such record in that channel", null),
		);

		connector.context?.emit({
			type: "messageDelete",
			remoteSpace: GUILD,
			remoteRoom: ROOM,
			id: "m1",
		});

		await bridge.idle();

		const mapping = await store.byRemote({
			registration: registrationKey(COMMUNITY, REGISTRATION),
			kind: "message",
			remoteId: "m1",
		});

		expect(client.deleteMessage).toHaveBeenCalledTimes(1);
		expect(mapping).toBeNull();
	});

	it("ignores rooms that are not linked", async () => {
		connector.context?.emit({
			type: "message",
			remoteSpace: GUILD,
			remoteRoom: "room-unlinked",
			id: "m9",
			author: { id: "alice-1", name: "Alice" },
			markdown: "nobody hears this",
		});

		await bridge.idle();

		expect(client.postMessage).not.toHaveBeenCalled();
	});

	it("uploads attachments with their description and spoiler flag", async () => {
		inboundMessage("m1", "look", {
			attachments: [
				{ url: "https://cdn.test/a.png", name: "a.png", alt: "a cat", spoiler: true },
				{ url: "https://cdn.test/huge.png", size: 999_999_999 },
			],
		});

		await bridge.idle();

		expect(client.postMessage.mock.calls[0]?.[0].attachments).toEqual([
			{
				blob: expect.objectContaining({ $type: "blob" }),
				name: "a.png",
				alt: "a cat",
				spoiler: true,
			},
		]);
	});

	it("retries a request the AppView rate limited", async () => {
		client.postMessage.mockRejectedValueOnce(
			new ColibriRequestError(429, "RateLimited", "slow down", 1),
		);

		inboundMessage("m1", "eventually");
		await bridge.idle();

		expect(client.postMessage).toHaveBeenCalledTimes(2);
	});

	it("retries an attachment upload the AppView rate limited", async () => {
		client.uploadBlob.mockRejectedValueOnce(
			new ColibriRequestError(429, "RateLimitExceeded", "slow down", 30),
		);

		inboundMessage("m1", "look", { attachments: [{ url: "https://cdn.test/a.png" }] });
		await bridge.idle();

		expect(client.fetchBytes).toHaveBeenCalledWith("https://cdn.test/a.png");
		expect(client.uploadBlob).toHaveBeenCalledTimes(2);

		expect(client.postMessage.mock.calls[0]?.[0].attachments).toEqual([
			{ blob: expect.objectContaining({ $type: "blob" }) },
		]);
	});

	it("adds a reaction to a relayed message", async () => {
		inboundMessage("m1", "react to me");
		await bridge.idle();

		connector.context?.emit({
			type: "reactionAdd",
			remoteSpace: GUILD,
			remoteRoom: ROOM,
			messageId: "m1",
			author: { id: "bob-1", name: "Bob" },
			emoji: "👍",
		});

		await bridge.idle();

		const posted = await client.postMessage.mock.results[0]?.value;

		expect(client.addReaction).toHaveBeenCalledWith(
			expect.objectContaining({
				target: { did: COMMUNITY, rkey: posted.rkey },
				author: { id: "bob-1", name: "Bob" },
				emoji: "👍",
			}),
		);
	});
});

describe("avatars", () => {
	const withAvatar = (id: string, avatarUrl?: string) => {
		return inboundMessage(id, "hi", {
			author: { id: "alice-1", name: "Alice", ...(avatarUrl ? { avatarUrl } : {}) },
		});
	};

	it("uploads an avatar once while it stays the same", async () => {
		withAvatar("m1", "https://cdn.test/a.png");
		withAvatar("m2", "https://cdn.test/a.png");
		await bridge.idle();

		expect(client.uploadBlob).toHaveBeenCalledTimes(1);
		expect(client.replaceAvatar).not.toHaveBeenCalled();
	});

	it("swaps the old avatar out of earlier records when it changes", async () => {
		withAvatar("m1", "https://cdn.test/a.png");
		await bridge.idle();

		client.uploadBlob.mockResolvedValueOnce({
			$type: "blob",
			ref: { $link: "bafynew" },
			mimeType: "image/png",
			size: 1,
		});

		withAvatar("m2", "https://cdn.test/b.png");
		await bridge.idle();

		expect(client.replaceAvatar).toHaveBeenCalledWith({
			community: COMMUNITY,
			registration: REGISTRATION,
			remoteId: "alice-1",
			avatar: expect.objectContaining({ ref: { $link: "bafynew" } }),
		});
	});

	it("posts without an avatar that is over the size limit", async () => {
		client.fetchBytes.mockResolvedValueOnce({
			bytes: new Uint8Array(5 * 1024 * 1024 + 1),
			mimeType: "image/gif",
		});

		withAvatar("m1", "https://cdn.test/a.gif");
		await bridge.idle();

		expect(client.uploadBlob).not.toHaveBeenCalled();

		expect(client.postMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				author: { id: "alice-1", name: "Alice" },
			}),
		);
	});

	it("drops a cached avatar that is over the size limit", async () => {
		client.uploadBlob.mockResolvedValueOnce({
			$type: "blob",
			ref: { $link: "bafyhuge" },
			mimeType: "image/gif",
			size: 6_252_508,
		});

		withAvatar("m1", "https://cdn.test/a.gif");
		await bridge.idle();

		client.fetchBytes.mockResolvedValueOnce({
			bytes: new Uint8Array(6_252_508),
			mimeType: "image/gif",
		});

		withAvatar("m2", "https://cdn.test/a.gif");
		await bridge.idle();

		expect(client.postMessage).toHaveBeenLastCalledWith(
			expect.objectContaining({
				author: { id: "alice-1", name: "Alice" },
			}),
		);

		expect(client.replaceAvatar).toHaveBeenCalledWith({
			community: COMMUNITY,
			registration: REGISTRATION,
			remoteId: "alice-1",
		});
	});

	it("uploads the avatar again after the AppView dropped it", async () => {
		client.postMessage.mockResolvedValueOnce({ rkey: "3lkposteddrop", avatarDropped: true });

		withAvatar("m1", "https://cdn.test/a.png");
		await bridge.idle();
		withAvatar("m2", "https://cdn.test/a.png");
		await bridge.idle();

		expect(client.uploadBlob).toHaveBeenCalledTimes(2);
	});

	it("drops queued avatar swaps once the registration is gone", async () => {
		withAvatar("m1", "https://cdn.test/a.png");
		await bridge.idle();

		let release = () => {};

		client.replaceAvatar.mockImplementationOnce(() => {
			return new Promise<number>((resolve) => {
				release = () => resolve(0);
			});
		});

		withAvatar("m2", "https://cdn.test/b.png");
		await vi.waitFor(() => expect(client.replaceAvatar).toHaveBeenCalledTimes(1));
		withAvatar("m3", "https://cdn.test/c.png");
		await vi.waitFor(() => expect(client.postMessage).toHaveBeenCalledTimes(3));

		current = [];
		await bridge.refresh();
		release();
		await bridge.idle();

		expect(client.replaceAvatar).toHaveBeenCalledTimes(1);
	});

	it("sends only the newest of several avatar swaps that wait in line", async () => {
		let uploads = 0;

		client.uploadBlob.mockImplementation(async () => ({
			$type: "blob",
			ref: { $link: `bafyupload${++uploads}` },
			mimeType: "image/png",
			size: 1,
		}));

		withAvatar("m1", "https://cdn.test/a.png");
		await bridge.idle();

		let release = () => {};

		client.replaceAvatar.mockImplementationOnce(() => {
			return new Promise<number>((resolve) => {
				release = () => resolve(0);
			});
		});

		withAvatar("m2", "https://cdn.test/b.png");
		await vi.waitFor(() => expect(client.replaceAvatar).toHaveBeenCalledTimes(1));
		withAvatar("m3", "https://cdn.test/c.png");
		withAvatar("m4", "https://cdn.test/d.png");
		await vi.waitFor(() => expect(client.postMessage).toHaveBeenCalledTimes(4));
		release();
		await bridge.idle();

		expect(client.replaceAvatar).toHaveBeenCalledTimes(2);

		expect(client.replaceAvatar).toHaveBeenLastCalledWith(
			expect.objectContaining({
				avatar: expect.objectContaining({ ref: { $link: "bafyupload4" } }),
			}),
		);
	});

	it("uploads the new avatar again when the Space's host no longer has it", async () => {
		withAvatar("m1", "https://cdn.test/a.png");
		await bridge.idle();

		client.replaceAvatar.mockRejectedValueOnce(
			new ColibriRequestError(400, "BlobNotFound", "upload it again", null),
		);

		withAvatar("m2", "https://cdn.test/b.png");
		await bridge.idle();
		withAvatar("m3", "https://cdn.test/b.png");
		await bridge.idle();

		expect(client.uploadBlob).toHaveBeenCalledTimes(3);
		expect(client.replaceAvatar).toHaveBeenCalledTimes(2);
	});

	it("retries an avatar swap the AppView answered with a server error", async () => {
		withAvatar("m1", "https://cdn.test/a.png");
		await bridge.idle();

		client.replaceAvatar.mockRejectedValueOnce(
			new ColibriRequestError(502, "UpstreamFailure", "bad gateway", null),
		);

		withAvatar("m2", "https://cdn.test/b.png");
		await bridge.idle();

		expect(client.replaceAvatar).toHaveBeenCalledTimes(2);
		expect(await store.avatar(registrationKey(COMMUNITY, REGISTRATION), "alice-1")).not.toBeNull();
	});

	it("removes the avatar from earlier records when the author drops it", async () => {
		withAvatar("m1", "https://cdn.test/a.png");
		await bridge.idle();
		withAvatar("m2");
		await bridge.idle();

		expect(client.replaceAvatar).toHaveBeenCalledWith({
			community: COMMUNITY,
			registration: REGISTRATION,
			remoteId: "alice-1",
		});
	});
});

describe("forwards", () => {
	it("forwards a relayed message and quotes one it never saw", async () => {
		const source = await relayed("m1");

		inboundMessage("m2", "", { forward: { remoteMessage: "m1", markdown: "anchor" } });
		inboundMessage("m3", "look", { forward: { remoteMessage: "elsewhere", markdown: "old news" } });
		await bridge.idle();

		expect(client.postMessage.mock.calls[1]?.[0]).toMatchObject({
			text: "",
			forward: { source: { space: CHANNEL, did: COMMUNITY, rkey: source }, text: "anchor" },
		});

		expect(client.postMessage.mock.calls[2]?.[0]).toMatchObject({ text: "look\n\nold news" });
		expect(client.postMessage.mock.calls[2]?.[0]).not.toHaveProperty("forward");
	});
});
