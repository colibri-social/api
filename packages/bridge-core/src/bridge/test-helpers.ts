import { vi } from "vitest";
import type {
	BridgedWrite,
	ColibriClient,
	EditMessageInput,
	ListMessagesOptions,
	MessagePage,
	MessageView,
	PostMessageInput,
	RegistrationView,
} from "../client.js";
import type {
	BridgeContext,
	Connector,
	ModeratingConnector,
	OutboundDelete,
	OutboundEdit,
	OutboundEmbed,
	OutboundMessage,
	OutboundReaction,
	OutboundThread,
	OutboundThreadChange,
	OutboundThreadRef,
	ReactingConnector,
	RemoteRoomInfo,
	ThreadingConnector,
} from "../connector.js";
import type { EventStreamOptions, ServerFrame } from "../events.js";
import type { BridgeStore } from "../store.js";
import { Bridge } from "./index.js";

type TestBridgeOptions = {
	client: ReturnType<typeof fakeClient>;
	connector: Connector;
	store: BridgeStore;
	onFrame?: (deliver: (frame: ServerFrame) => void) => void;
	onChannels?: (channels: string[]) => void;
	onStream?: (stream: EventStreamOptions) => void;
	sleep?: (ms: number) => Promise<void>;
};

export const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
const BRIDGE_DID = "did:plc:bridgexxxxxxxxxxxxxxxxxxxxxx";
export const MEMBER = "did:plc:memberxxxxxxxxxxxxxxxxxxxxx";
export const CHANNEL = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3lkchannel001`;
export const THREAD = `at:space/${COMMUNITY}/social.colibri.beta.channel.thread/3lkthread0001`;
export const REGISTRATION = "3lkbridgeaaaa";
export const GUILD = "guild-1";
export const ROOM = "room-1";

export const registration = (overrides: Partial<RegistrationView> = {}): RegistrationView => {
	return {
		id: REGISTRATION,
		community: COMMUNITY,
		bridge: BRIDGE_DID,
		platform: "test",
		remoteSpace: GUILD,
		remoteSpaceName: "Guild",
		links: [{ channel: CHANNEL, remoteRoom: ROOM, remoteName: "general" }],
		enabled: true,
		createdBy: MEMBER,
		createdAt: "2026-09-24T00:00:00.000Z",
		...overrides,
	} as RegistrationView;
};

export const messageView = (overrides: Record<string, unknown> = {}): MessageView => {
	return {
		uri: `at://${MEMBER}/social.colibri.beta.message/3lkmsg0000001`,
		rkey: "3lkmsg0000001",
		channel: CHANNEL,
		author: { did: MEMBER, handle: "member.test", displayName: "Member", isBot: false },
		text: "hello bold",
		facets: [
			{
				index: { byteStart: 6, byteEnd: 10 },
				features: [{ $type: "social.colibri.beta.richtext.facet#bold" }],
			},
		],
		createdAt: "2026-09-24T00:00:00.000Z",
		attachments: [],
		reactions: [],
		labels: [],
		...overrides,
	} as unknown as MessageView;
};

export class FakeConnector implements ReactingConnector, ThreadingConnector, ModeratingConnector {
	readonly platform = "test";
	context: BridgeContext | null = null;
	sent: OutboundMessage[] = [];
	edits: Array<{ id: string; markdown: string }> = [];
	editEmbeds: OutboundEmbed[][] = [];
	deletes: string[] = [];
	reactions: Array<{ event: "add" | "remove"; reaction: OutboundReaction }> = [];
	threads: OutboundThread[] = [];
	renames: OutboundThreadChange[] = [];
	archived: OutboundThreadRef[] = [];
	removed: OutboundDelete[] = [];
	nextId = 1;

	async start(context: BridgeContext) {
		this.context = context;
	}
	async stop() {}
	async listRooms(): Promise<RemoteRoomInfo[]> {
		return [{ id: ROOM, name: "general" }];
	}
	async sendMessage(message: OutboundMessage) {
		this.sent.push(message);

		return `remote-${this.nextId++}`;
	}
	async editMessage(edit: OutboundEdit) {
		this.edits.push({ id: edit.id, markdown: edit.markdown });
		this.editEmbeds.push(edit.embeds);
	}
	async deleteMessage(target: { id: string }) {
		this.deletes.push(target.id);
	}
	async addReaction(reaction: OutboundReaction) {
		this.reactions.push({ event: "add", reaction });
	}
	async removeReaction(reaction: OutboundReaction) {
		this.reactions.push({ event: "remove", reaction });
	}
	async createThread(thread: OutboundThread) {
		this.threads.push(thread);

		return `remote-thread-${this.threads.length}`;
	}
	async renameThread(thread: OutboundThreadChange) {
		this.renames.push(thread);
	}
	async archiveThread(thread: OutboundThreadRef) {
		this.archived.push(thread);
	}
	async removeMessage(target: OutboundDelete) {
		this.removed.push(target);
	}
}

export const fakeClient = (registrations: () => RegistrationView[]) => {
	let rkeys = 0;

	const client = {
		did: BRIDGE_DID,
		appviewUrl: "https://appview.test",
		getConfiguration: vi.fn(async () => registrations()),
		putRemoteRooms: vi.fn(async () => {}),
		createPairing: vi.fn(async () => ({ code: "ABCD2345", expiresAt: "2026-09-24T00:10:00Z" })),
		postMessage: vi.fn(
			async (_input: PostMessageInput): Promise<BridgedWrite> => ({
				rkey: `3lkposted${String(++rkeys).padStart(4, "a")}`,
			}),
		),
		editMessage: vi.fn(async (_input: EditMessageInput) => {}),
		deleteMessage: vi.fn(async () => {}),
		addReaction: vi.fn(async () => ({ rkey: `3lkreact${String(++rkeys).padStart(5, "a")}` })),
		removeReaction: vi.fn(async () => {}),
		uploadBlob: vi.fn(async () => ({
			$type: "blob",
			ref: { $link: "bafyavatar" },
			mimeType: "image/png",
			size: 1,
		})),
		fetchBytes: vi.fn(async (_url: string) => ({
			bytes: new Uint8Array([1]),
			mimeType: "image/png",
		})),
		createThread: vi.fn(async () => ({ thread: THREAD })),
		updateThread: vi.fn(async () => {}),
		deleteThread: vi.fn(async () => {}),
		hideMessage: vi.fn(async () => {}),
		listMessages: vi.fn(
			async (_channel: string, _options?: ListMessagesOptions): Promise<MessagePage> => ({
				messages: [],
			}),
		),
		listThreads: vi.fn(
			async (_input: {
				community: string;
				channel: string;
			}): Promise<{ threads: unknown[]; cursor?: string }> => ({ threads: [] }),
		),
		getMember: vi.fn(async (input: { did: string }) => ({
			did: input.did,
			member: true,
			owner: false,
			roles: [{ rkey: "3lkrole000001", name: "Helper", position: 1 }],
			permissions: ["messaging.send"],
		})),
		leave: vi.fn(async () => {}),
		replaceAvatar: vi.fn(async () => 0),
	};

	return client;
};

export const threadView = (overrides: Record<string, unknown> = {}) => {
	return {
		space: THREAD,
		channel: CHANNEL,
		community: COMMUNITY,
		name: "Plans",
		createdBy: MEMBER,
		createdAt: "2026-09-24T00:00:00.000Z",
		lastActivityAt: "2026-09-24T00:00:00.000Z",
		messageCount: 0,
		participants: [],
		viewer: {},
		...overrides,
	};
};

export const threadFrame = (event: string, detail: Record<string, unknown>): ServerFrame => {
	return {
		$type: "social.colibri.beta.sync.defs#threadEvent",
		event,
		community: COMMUNITY,
		...detail,
	};
};

export const startTestBridge = async (options: TestBridgeOptions): Promise<Bridge> => {
	const bridge = new Bridge({
		client: options.client as unknown as ColibriClient,
		connector: options.connector,
		store: options.store,
		sleep: options.sleep ?? (async () => {}),
		createEventStream: (streamOptions: EventStreamOptions) => {
			options.onFrame?.(streamOptions.onFrame);
			options.onStream?.(streamOptions);

			return {
				start: () => {},
				stop: () => {},
				setChannels: (channels: Iterable<string>) => options.onChannels?.([...channels]),
			};
		},
	});

	await bridge.start();

	return bridge;
};
