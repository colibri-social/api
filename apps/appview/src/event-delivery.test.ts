import { afterEach, describe, expect, it, vi } from "vitest";
import type { EventMessage, MessageView } from "./announce.js";
import type { BusDelivery } from "./bus.js";
import type { AppContext } from "./context.js";
import { eventDelivery } from "./event-delivery.js";
import { type ThreadRow, type ThreadView, ThreadViews } from "./views/thread.js";
import type { ChannelFrame, EventServer, ServerFrame } from "./ws/events.js";

const SPACE = "ats://did:plc:community/social.colibri.beta.channel.text/3lkchannel0000";
const COMMUNITY = "did:plc:community";
const VIEWER = "did:plc:viewer";

const harness = (waitForReplay = vi.fn(async () => true), main = true) => {
	const sent: { space: string; frame: ServerFrame }[] = [];

	const events = {
		publishToChannel: (space: string, frame: ChannelFrame) => {
			sent.push({ space, frame: typeof frame === "function" ? frame(VIEWER) : frame });
		},
		publishToCommunityPermission: vi.fn(async () => {}),
		publishToCommunityViewers: vi.fn(async () => {}),
		publishToBridges: vi.fn(async () => {}),
	} as unknown as EventServer;

	const ctx = {
		config: { PUBLIC_URL: "https://appview.test", SIGNING_KEY: "a".repeat(64) },
		database: { waitForReplay },
		nodeId: "node-a",
		loader: {
			threadRow: vi.fn(async () => null),
			authz: vi.fn(async () => ({})),
		},
		log: { warn: vi.fn(), debug: vi.fn() },
		sync: { notifyWrite: vi.fn(), renewLapsedRegistration: vi.fn() },
	} as unknown as AppContext;

	const authz = vi.fn();
	const voice = vi.fn(async () => {});
	const heldRenewals = { hold: vi.fn() };

	const deliver = eventDelivery({
		ctx,
		events,
		authz,
		isMain: () => main,
		heldRenewals,
		voice,
	});

	return { deliver, sent, events, ctx, authz, voice, heldRenewals, waitForReplay };
};

const remote = (
	message: EventMessage,
	lsn: string | null = "0/16B3748",
): BusDelivery<EventMessage> => {
	return { message, origin: "node-main", lsn, local: false };
};

const message = {
	uri: `${SPACE}/message`,
	rkey: "3lkmessage0000",
	text: "hi",
	author: { did: "did:plc:author", handle: "author.test" },
	attachments: [],
} as unknown as MessageView;

afterEach(() => vi.restoreAllMocks());

describe("eventDelivery", () => {
	it("renders a message recipe into a messageEvent for each viewer", async () => {
		const { deliver, sent } = harness();

		await deliver(remote({ t: "message", space: SPACE, event: "create", message, imported: true }));

		expect(sent).toEqual([
			{
				space: SPACE,
				frame: expect.objectContaining({
					$type: "social.colibri.beta.sync.defs#messageEvent",
					event: "create",
					channel: SPACE,
					imported: true,
					message: expect.objectContaining({ rkey: "3lkmessage0000" }),
				}),
			},
		]);
	});

	it("waits for the replica before reporting changed history", async () => {
		const { deliver, sent, waitForReplay } = harness();

		await deliver(
			remote({
				t: "history",
				space: SPACE,
				oldest: "3lkmessage0000",
				newest: "3lkmessage0009",
			}),
		);

		expect(waitForReplay).toHaveBeenCalled();

		expect(sent).toEqual([
			{
				space: SPACE,
				frame: {
					$type: "social.colibri.beta.sync.defs#historyEvent",
					channel: SPACE,
					oldest: "3lkmessage0000",
					newest: "3lkmessage0009",
				},
			},
		]);
	});

	it("does not wait for the replica on frames that need no database", async () => {
		const { deliver, waitForReplay } = harness();

		await deliver(remote({ t: "message", space: SPACE, event: "create", message }));

		expect(waitForReplay).not.toHaveBeenCalled();
	});

	it("waits for the replica before rendering a thread recipe from another node", async () => {
		const { deliver, waitForReplay } = harness();

		await deliver(
			remote({
				t: "thread",
				recipe: {
					community: COMMUNITY,
					space: SPACE,
					event: "update",
					whenHidden: "skip",
					bridges: true,
				},
			}),
		);

		expect(waitForReplay).toHaveBeenCalledWith("0/16B3748", expect.any(Number));
	});

	it("removes a moved thread only for viewers who lost access to it", async () => {
		const { deliver, events } = harness();
		const row = { space: SPACE, channel: "new-channel" } as ThreadRow;
		const view = { space: SPACE } as unknown as ThreadView;

		vi.spyOn(ThreadViews.prototype, "row").mockResolvedValue(row);

		vi.spyOn(ThreadViews.prototype, "view").mockImplementation(async (_row, _authz, did) =>
			did === VIEWER ? view : null,
		);

		await deliver(
			remote({
				t: "thread",
				recipe: {
					community: COMMUNITY,
					space: SPACE,
					event: "update",
					whenHidden: "gone",
					bridges: false,
				},
			}),
		);

		const build = vi.mocked(events.publishToCommunityViewers).mock.calls[0]?.[1];

		expect(await build?.(VIEWER)).toMatchObject({ event: "update", thread: view });

		expect(await build?.("did:plc:outsider")).toEqual({
			$type: "social.colibri.beta.sync.defs#threadEvent",
			event: "delete",
			community: COMMUNITY,
			space: SPACE,
		});
	});

	it("still delivers when the replica stays behind", async () => {
		const { deliver, events, ctx } = harness(vi.fn(async () => false));
		const frame = { $type: "social.colibri.beta.sync.defs#moderationEvent" };

		await deliver(
			remote({
				t: "communityPermission",
				community: COMMUNITY,
				permission: "moderation.viewLog",
				frame,
			}),
		);

		expect(ctx.log.warn).toHaveBeenCalled();

		expect(events.publishToCommunityPermission).toHaveBeenCalledWith(
			COMMUNITY,
			"moderation.viewLog",
			frame,
		);
	});

	it("skips the wait for its own messages", async () => {
		const { deliver, waitForReplay } = harness();

		await deliver({
			message: {
				t: "thread",
				recipe: {
					community: COMMUNITY,
					space: SPACE,
					event: "update",
					whenHidden: "skip",
					bridges: false,
				},
			},
			origin: "node-main",
			lsn: null,
			local: true,
		});

		expect(waitForReplay).not.toHaveBeenCalled();
	});

	it("hands authorization changes to the local listeners", async () => {
		const { deliver, authz } = harness();
		const change = { community: COMMUNITY, collection: "social.colibri.beta.member" };

		await deliver(remote({ t: "authz", change }));

		expect(authz).toHaveBeenCalledWith(change);
	});

	it("runs a voice command only on the node it names", async () => {
		const { deliver, voice } = harness();
		const command = { channel: SPACE, subject: VIEWER, disconnect: true };

		await deliver(remote({ t: "voiceCommand", node: "node-b", command }));
		await deliver(remote({ t: "voiceCommand", node: "node-a", command }));

		expect(voice).toHaveBeenCalledTimes(1);
		expect(voice).toHaveBeenCalledWith(command);
	});

	it("queues a sync hint another node forwarded", async () => {
		const { deliver, ctx } = harness();

		const hint = {
			trigger: "clientHint" as const,
			notifiedAt: 1_000,
		};

		await deliver(remote({ t: "syncHint", space: SPACE, author: VIEWER, hint }, null));

		expect(ctx.sync.notifyWrite).toHaveBeenCalledWith(SPACE, VIEWER, hint);
	});

	it("ignores a forwarded sync hint on a node that can't become main", async () => {
		const { deliver, ctx } = harness(undefined, false);

		await deliver(
			remote(
				{
					t: "syncHint",
					space: SPACE,
					author: VIEWER,
					hint: { trigger: "clientHint", notifiedAt: 1_000 },
				},
				null,
			),
		);

		expect(ctx.sync.notifyWrite).not.toHaveBeenCalled();
	});

	it("renews a registration the last main node had not finished", async () => {
		const { deliver, ctx } = harness();

		await deliver(remote({ t: "renewalHint", space: SPACE, spaceRev: "3rev1" }, null));

		expect(ctx.sync.renewLapsedRegistration).toHaveBeenCalledWith(SPACE, "3rev1");
	});

	it("keeps a renewal for later while another node may still be main", async () => {
		const { deliver, ctx, heldRenewals } = harness(undefined, false);

		await deliver(remote({ t: "renewalHint", space: SPACE, spaceRev: "3rev1" }, null));

		expect(ctx.sync.renewLapsedRegistration).not.toHaveBeenCalled();
		expect(heldRenewals.hold).toHaveBeenCalledWith(SPACE, "3rev1");
	});

	it("skips a sync hint this node published itself", async () => {
		const { deliver, ctx } = harness();

		await deliver({
			message: {
				t: "syncHint",
				space: SPACE,
				author: VIEWER,
				hint: { trigger: "clientHint", notifiedAt: 1_000 },
			},
			origin: "node-a",
			lsn: null,
			local: true,
		});

		expect(ctx.sync.notifyWrite).not.toHaveBeenCalled();
	});
});
