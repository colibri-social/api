import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageView, RegistrationView } from "../client.js";
import type { ServerFrame } from "../events.js";
import { MemoryBridgeStore } from "../store.js";
import { type Bridge, registrationKey } from "./index.js";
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
} from "./test-helpers.js";

let connector: FakeConnector;
let client: ReturnType<typeof fakeClient>;
let bridge: Bridge;
let deliver: (frame: ServerFrame) => void;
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
		onFrame: (frame) => {
			deliver = frame;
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

describe("from Colibri to the other service", () => {
	const messageFrame = (event: "create" | "update", message: MessageView) => {
		return deliver({
			$type: "social.colibri.beta.sync.defs#messageEvent",
			event,
			channel: CHANNEL,
			message,
		});
	};

	it("sends a Colibri message as markdown under the author's name", async () => {
		messageFrame("create", messageView());
		await bridge.idle();

		expect(connector.sent).toEqual([
			expect.objectContaining({
				remoteSpace: GUILD,
				remoteRoom: ROOM,
				author: { did: MEMBER, name: "Member", handle: "member.test" },
				markdown: "hello **bold**",
			}),
		]);
	});

	it("sends a message once even when its event arrives twice", async () => {
		messageFrame("create", messageView());
		messageFrame("create", messageView());
		await bridge.idle();

		expect(connector.sent).toHaveLength(1);
	});

	it("does not send an edit of a message it never sent", async () => {
		messageFrame(
			"update",
			messageView({ text: "changed", facets: [], updatedAt: "2026-09-24T00:01:00.000Z" }),
		);

		await bridge.idle();

		expect(connector.sent).toEqual([]);
	});

	it("does not send a message from more than a day ago as new", async () => {
		vi.setSystemTime(new Date("2026-10-30T00:00:00.000Z"));
		messageFrame("create", messageView());
		await bridge.idle();

		expect(connector.sent).toEqual([]);
	});

	it("recognises what it sent under the legacy space URI format", async () => {
		const legacyChannel = CHANNEL.replace(/^at:space\/([^/]+)\//, "at://$1/space/");

		await store.put({
			registration: registrationKey(COMMUNITY, REGISTRATION),
			channel: legacyChannel,
			kind: "message",
			remoteId: "remote-original",
			rkey: `${legacyChannel} ${MEMBER} 3lkmsg0000001`,
			origin: "colibri",
		});

		messageFrame("create", messageView());

		messageFrame(
			"update",
			messageView({ text: "changed", facets: [], updatedAt: "2026-09-24T00:01:00.000Z" }),
		);

		await bridge.idle();

		expect(connector.sent).toEqual([]);
		expect(connector.edits).toEqual([{ id: "remote-original", markdown: "changed" }]);
	});

	it("does not send a message another bridge imported from earlier history", async () => {
		deliver({
			$type: "social.colibri.beta.sync.defs#messageEvent",
			event: "create",
			channel: CHANNEL,
			message: messageView(),
			imported: true,
		});

		await bridge.idle();

		expect(connector.sent).toEqual([]);
	});

	it("does not send back a message it relayed itself", async () => {
		messageFrame(
			"create",
			messageView({
				author: {
					did: COMMUNITY,
					handle: "community.test",
					displayName: "Alice",
					isBot: true,
					bridge: { registration: REGISTRATION, platform: "test", remoteId: "alice-1" },
				},
			}),
		);

		await bridge.idle();

		expect(connector.sent).toEqual([]);
	});

	it("passes on a message another bridge relayed", async () => {
		messageFrame(
			"create",
			messageView({
				author: {
					did: COMMUNITY,
					handle: "community.test",
					displayName: "Carol",
					isBot: true,
					bridge: { registration: "3lkotherbridg", platform: "chat", remoteId: "carol" },
				},
			}),
		);

		await bridge.idle();

		expect(connector.sent).toHaveLength(1);
	});

	it("edits and deletes what it sent", async () => {
		messageFrame("create", messageView());
		await bridge.idle();

		messageFrame(
			"update",
			messageView({ text: "changed", facets: [], updatedAt: "2026-09-24T00:01:00.000Z" }),
		);

		deliver({
			$type: "social.colibri.beta.sync.defs#messageEvent",
			event: "delete",
			channel: CHANNEL,
			subject: { did: MEMBER, rkey: "3lkmsg0000001" },
		});

		await bridge.idle();

		expect(connector.edits).toEqual([{ id: "remote-1", markdown: "changed" }]);
		expect(connector.deletes).toEqual(["remote-1"]);
	});

	it("sends attachment details and link previews, minus the ones the author suppressed", async () => {
		messageFrame(
			"create",
			messageView({
				attachments: [
					{
						url: "https://appview.test/blob/a",
						mimeType: "image/png",
						name: "a.png",
						size: 10,
						alt: "a cat",
						spoiler: true,
						width: 4,
						height: 3,
					},
				],
				embeds: [
					{ uri: "https://example.com", title: "Example", image: { url: "https://img.test/1" } },
					{ uri: "https://hidden.test", title: "Hidden" },
				],
				suppressedEmbeds: ["https://hidden.test"],
			}),
		);

		await bridge.idle();

		expect(connector.sent[0]?.attachments).toEqual([
			{
				url: "https://appview.test/blob/a",
				mimeType: "image/png",
				name: "a.png",
				size: 10,
				alt: "a cat",
				spoiler: true,
				width: 4,
				height: 3,
			},
		]);

		expect(connector.sent[0]?.embeds).toEqual([
			{ url: "https://example.com", title: "Example", imageUrl: "https://img.test/1" },
		]);
	});

	it("sends no link previews when the author suppressed them all", async () => {
		messageFrame(
			"create",
			messageView({
				embeds: [{ uri: "https://example.com", title: "Example" }],
				suppressedEmbeds: ["https://example.com"],
			}),
		);

		await bridge.idle();

		expect(connector.sent[0]?.embeds).toEqual([]);
	});

	it("sends link previews with an edit", async () => {
		messageFrame("create", messageView());
		await bridge.idle();

		messageFrame(
			"update",
			messageView({
				updatedAt: "2026-09-24T00:01:00.000Z",
				embeds: [{ uri: "https://example.com", siteName: "Example" }],
			}),
		);

		await bridge.idle();

		expect(connector.editEmbeds).toEqual([[{ url: "https://example.com", siteName: "Example" }]]);
	});

	it("reacts once per emoji and takes the reaction back when the last person does", async () => {
		messageFrame("create", messageView());
		await bridge.idle();

		const reaction = (event: "create" | "delete", actor: string) => {
			return deliver({
				$type: "social.colibri.beta.sync.defs#reactionEvent",
				event,
				channel: CHANNEL,
				target: { did: MEMBER, rkey: "3lkmsg0000001" },
				emoji: "🎉",
				actor,
			});
		};

		reaction("create", MEMBER);
		reaction("create", "did:plc:secondmemberxxxxxxxxxxxxxx");
		reaction("delete", MEMBER);
		await bridge.idle();
		expect(connector.reactions.map((entry) => entry.event)).toEqual(["add"]);

		reaction("delete", "did:plc:secondmemberxxxxxxxxxxxxxx");
		await bridge.idle();
		expect(connector.reactions.map((entry) => entry.event)).toEqual(["add", "remove"]);
	});
});

describe("moderation", () => {
	const hide = (did: string, rkey: string) => {
		return deliver({
			$type: "social.colibri.beta.sync.defs#labelEvent",
			event: "create",
			space: CHANNEL,
			subject: { did, collection: "social.colibri.beta.message", rkey },
			val: "hidden",
			src: COMMUNITY,
		});
	};

	it("deletes its copy of a Colibri message a moderator hid", async () => {
		deliver({
			$type: "social.colibri.beta.sync.defs#messageEvent",
			event: "create",
			channel: CHANNEL,
			message: messageView(),
		});

		await bridge.idle();

		hide(MEMBER, "3lkmsg0000001");
		await bridge.idle();

		expect(connector.deletes).toEqual(["remote-1"]);
	});

	it("removes the original of a hidden message only when mirroring is on", async () => {
		const rkey = await relayed("m1");

		hide(COMMUNITY, rkey);
		await bridge.idle();
		expect(connector.removed).toEqual([]);

		current = [registration({ mirrorModeration: true })];
		await bridge.refresh();
		hide(COMMUNITY, rkey);
		await bridge.idle();

		expect(connector.removed).toEqual([{ remoteSpace: GUILD, remoteRoom: ROOM, id: "m1" }]);
	});

	it("hides a Colibri message when a moderator removes its copy, if mirroring is on", async () => {
		current = [registration({ mirrorModeration: true })];
		await bridge.refresh();

		deliver({
			$type: "social.colibri.beta.sync.defs#messageEvent",
			event: "create",
			channel: CHANNEL,
			message: messageView(),
		});

		await bridge.idle();

		connector.context?.emit({
			type: "messageDelete",
			remoteSpace: GUILD,
			remoteRoom: ROOM,
			id: "remote-1",
		});

		await bridge.idle();

		expect(client.hideMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				channel: CHANNEL,
				subject: { did: MEMBER, rkey: "3lkmsg0000001" },
			}),
		);
	});

	it("leaves a message mirrored in from another registration alone when its copy is removed", async () => {
		current = [registration({ mirrorModeration: true })];
		await bridge.refresh();

		deliver({
			$type: "social.colibri.beta.sync.defs#messageEvent",
			event: "create",
			channel: CHANNEL,
			message: messageView({
				author: {
					did: COMMUNITY,
					handle: "community.test",
					displayName: "Bob",
					isBot: true,
					bridge: { registration: "3lkotherbridg", platform: "other", remoteId: "bob-1" },
				},
			}),
		});

		await bridge.idle();

		connector.context?.emit({
			type: "messageDelete",
			remoteSpace: GUILD,
			remoteRoom: ROOM,
			id: "remote-1",
		});

		await bridge.idle();

		const mapping = await store.byRemote({
			registration: registrationKey(COMMUNITY, REGISTRATION),
			kind: "message",
			remoteId: "remote-1",
		});

		expect(connector.sent).toHaveLength(1);
		expect(client.hideMessage).not.toHaveBeenCalled();
		expect(mapping).toBeNull();
	});
});
