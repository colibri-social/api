import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { CommunityLoader } from "@colibri-social/community";
import { createTtlCache, type LinkEmbed } from "@colibri-social/embeds";
import {
	COLLECTIONS,
	channelSpace,
	LABEL_VALUES,
	SPACE_TYPES,
	threadSpace,
} from "@colibri-social/lexicons";
import { firstTidAt, nextTid } from "@colibri-social/space";
import type { RepoChange } from "@colibri-social/space-sync";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { busAnnouncer, type EventMessage } from "./announce.js";
import { type EventBus, memoryBus } from "./bus.js";
import type { AppContext } from "./context.js";
import { eventDelivery } from "./event-delivery.js";
import { createLinkEmbedResolver } from "./link-embeds.js";
import type { Logger } from "./logger.js";
import { verifyMediaGrant } from "./media-token.js";
import { connectPipeline } from "./pipeline.js";
import type { ChannelFrame, EventServer, ServerFrame } from "./ws/events.js";

const stalledIndexing = { enabled: false };
const indexing = { onStart: () => {} };

const pushed = vi.hoisted(() => ({
	deleted: [] as unknown[],
	deletedFor: [] as unknown[][],
	edited: [] as unknown[],
	readMoved: [] as unknown[][],
	notified: [] as string[],
	notifiedMessages: [] as unknown[],
}));

vi.mock("@colibri-social/notifications", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@colibri-social/notifications")>();

	return {
		...actual,
		indexMessage: (...args: Parameters<typeof actual.indexMessage>) => {
			indexing.onStart();

			return stalledIndexing.enabled ? new Promise<never>(() => {}) : actual.indexMessage(...args);
		},
		deliverMessageDeleted: async (
			_deps: unknown,
			_senders: unknown,
			message: unknown,
			recipients: unknown[],
		) => {
			pushed.deleted.push(message);
			pushed.deletedFor.push(recipients);

			return 0;
		},
		deliverNotification: async (
			_deps: unknown,
			_senders: unknown,
			row: { recipient: string },
			message: unknown,
		) => {
			pushed.notified.push(row.recipient);
			pushed.notifiedMessages.push(message);
		},
		deliverMessageEdited: async (
			_deps: unknown,
			_senders: unknown,
			message: unknown,
			sender: unknown,
			options?: { suppressed?: (recipients: string[]) => Promise<ReadonlySet<string>> },
		) => {
			pushed.edited.push({ message, sender, suppressed: options?.suppressed });

			return 0;
		},
	};
});

vi.mock("./push-delivery.js", () => ({
	pushDelivery: () => ({
		enabled: true,
		senders: {},
		options: {},
		readMoved: (...args: unknown[]) => pushed.readMoved.push(args),
		close: () => {},
	}),
}));

const COMMUNITY = "did:plc:2hnjxkqm6bpuvvpjbztkxxxx";
const AUTHOR = "did:plc:7fkdlwjqmzcuvvpjbztkaaaa";
const LABELER = "did:plc:labelerlabelerlabelerlabl";
const CHANNEL_SKEY = "3lkpipelinetest";
const VIEWER = "did:plc:viewerviewerviewerviewer";
const SIGNING_KEY = "f".repeat(64);
const ATTACHMENT_CID = "bafkreiattachmentxxxxxxxxxxxxxxxxxxxx";
const SPACE = channelSpace(COMMUNITY, SPACE_TYPES.channelText, CHANNEL_SKEY);
const OTHER_SPACE = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkpipelineother");
const OTHER_AUTHOR = "did:plc:originalauthor000000000";
const NOW = "2026-08-23T00:00:00.000Z";

let database: TestDatabase;
let published: { space: string; frame: ServerFrame }[];
let emit: (change: RepoChange) => void;
let emitSpaceDeleted: (uri: string) => void;
let disconnect: () => Promise<void>;
let communityDeletes: string[];
let authzChanges: string[];
let forgotten: string[];
let releasePreview: () => void;
let instantPreview: boolean;
let threadWrites: { community: string; space: string; record: Record<string, unknown> }[];
let bus: EventBus<EventMessage>;
let delivering: Promise<void> | undefined;
const busErrors: unknown[] = [];
let voicePresence: Map<string, string>;
let queuedDeliveries: { recipient: string; method: string; body: Record<string, unknown> }[];
let deliveryRuns: number;
let ctx: AppContext;

const laggingReplica = (replica: TestDatabase, caughtUp: () => boolean) => {
	const reads = (target: TestDatabase["db"]) => {
		return new Proxy(target, {
			get: (inner, key) => {
				const source = key === "select" && !caughtUp() ? replica.db : inner;
				const value = Reflect.get(source, key);

				return typeof value === "function" ? value.bind(source) : value;
			},
		});
	};

	return { ...database, db: reads(database.db) };
};

const framesOfType = (suffix: string) => {
	return published.filter(
		(entry) => entry.frame.$type === `social.colibri.beta.sync.defs#${suffix}`,
	);
};

const putMessageRow = async (rkey: string, text = "hello", attachments?: unknown[]) => {
	await database.db.insert(database.tables.messages).values({
		space: SPACE,
		author: AUTHOR,
		rkey,
		placement: rkey,
		community: COMMUNITY,
		text,
		createdAt: NOW,
		fromLegacyRepo: false,
		indexedAt: NOW,
		...(attachments ? { attachments } : {}),
	});
};

const putAttachedMessageRow = (rkey: string) => {
	return putMessageRow(rkey, "look at this", [
		{
			blob: { ref: { $link: ATTACHMENT_CID }, mimeType: "image/png", size: 1234 },
			name: "cat.png",
		},
	]);
};

const putForwardedMessageRow = async (rkey: string, mentioned: string, attachments?: unknown[]) => {
	await database.db.insert(database.tables.messages).values({
		space: SPACE,
		author: AUTHOR,
		rkey,
		placement: rkey,
		community: COMMUNITY,
		text: "",
		createdAt: NOW,
		forward: {
			source: { space: OTHER_SPACE, did: OTHER_AUTHOR, rkey: "3lkmsgsource" },
			createdAt: NOW,
			text: "the original",
			facets: [mentionFacet(mentioned)],
			...(attachments ? { attachments } : {}),
		},
		fromLegacyRepo: false,
		indexedAt: NOW,
	});
};

const notificationsFor = (recipient: string) => {
	return database.db
		.select()
		.from(database.tables.notifications)
		.where(eq(database.tables.notifications.recipient, recipient));
};

const putLabelRow = async (subjectRkey: string, val: string, negated = false) => {
	await database.db.insert(database.tables.labels).values({
		space: SPACE,
		src: LABELER,
		rkey: nextTid(),
		subjectDid: AUTHOR,
		subjectCollection: COLLECTIONS.message,
		subjectRkey,
		val,
		negated,
		createdAt: NOW,
	});
};

const messageChange = (rkey: string): RepoChange => {
	return {
		space: SPACE,
		author: AUTHOR,
		puts: [
			{
				collection: COLLECTIONS.message,
				rkey,
				cid: "bafyreictest",
				value: { $type: COLLECTIONS.message, text: "hello", createdAt: NOW },
			},
		],
		deletes: [],
	};
};

const mentionFacet = (did: string) => {
	return {
		index: { byteStart: 0, byteEnd: 1 },
		features: [{ $type: "social.colibri.beta.richtext.facet#mention", did }],
	};
};

const forwardedMessageChange = (rkey: string, mentioned: string): RepoChange => {
	return {
		space: SPACE,
		author: AUTHOR,
		puts: [
			{
				collection: COLLECTIONS.message,
				rkey,
				cid: "bafyreictestforward",
				value: {
					$type: COLLECTIONS.message,
					text: "",
					createdAt: NOW,
					forward: {
						source: { space: OTHER_SPACE, did: OTHER_AUTHOR, rkey: "3lkmsgsource" },
						createdAt: NOW,
						text: "the original",
						facets: [mentionFacet(mentioned)],
					},
				},
			},
		],
		deletes: [],
	};
};

const REMOTE_READER = "did:plc:remotereaderxxxxxxxxxxxx";

const notifyRemoteReader = async (rkey: string, recipient = REMOTE_READER) => {
	await database.db.insert(database.tables.notifications).values({
		id: `n-${rkey}`,
		recipient,
		kind: "message",
		community: COMMUNITY,
		space: SPACE,
		author: AUTHOR,
		messageAuthor: AUTHOR,
		messageRkey: rkey,
		mentionRole: null,
		originAppview: null,
		view: null,
		indexedAt: NOW,
		seenAt: null,
	});
};

const queuedOf = (method: string) => {
	return queuedDeliveries.filter(
		(entry) => entry.method === `social.colibri.beta.federation.${method}`,
	);
};

const labelChange = (subjectRkey: string, val: string, neg: boolean): RepoChange => {
	return {
		space: SPACE,
		author: LABELER,
		puts: [
			{
				collection: COLLECTIONS.label,
				rkey: nextTid(),
				cid: "bafyreictestlabel",
				value: {
					$type: COLLECTIONS.label,
					subject: { did: AUTHOR, collection: COLLECTIONS.message, rkey: subjectRkey },
					val,
					neg,
					createdAt: NOW,
				},
			},
		],
		deletes: [],
	};
};

beforeEach(async () => {
	database = await openTestDatabase();
	published = [];
	instantPreview = false;
	pushed.deleted = [];
	pushed.deletedFor = [];
	pushed.edited = [];
	pushed.readMoved = [];
	communityDeletes = [];
	authzChanges = [];
	forgotten = [];
	threadWrites = [];
	pushed.notified = [];
	pushed.notifiedMessages = [];
	voicePresence = new Map();
	queuedDeliveries = [];
	deliveryRuns = 0;

	ctx = {
		database,
		config: {
			PUBLIC_URL: "https://appview.test",
			SIGNING_KEY,
			notifications: {},
			pushProviders: [],
		},
		loader: new CommunityLoader({ db: database.db, tables: database.tables }),
		linkEmbeds: createLinkEmbedResolver({
			cache: createTtlCache<LinkEmbed>(),
			log: { debug: () => {} } as unknown as Logger,
			fetchPreview: (uri) =>
				new Promise<LinkEmbed>((resolve) => {
					releasePreview = () => resolve({ uri, siteName: "Tenor" });

					if (instantPreview) releasePreview();
				}),
		}),
		log: { warn: () => {}, debug: () => {} },
		identity: {
			resolveDid: async () => {
				throw new Error("no identity in tests");
			},
			resolveVerifiedHandle: async () => {
				throw new Error("no identity in tests");
			},
			resolveVerifiedHandles: async () => {
				throw new Error("no identity in tests");
			},
		},
		syncEngine: {
			on: (event: string, listener: (arg: never) => void) => {
				if (event === "changed") emit = listener as (change: RepoChange) => void;
				if (event === "spaceDeleted") emitSpaceDeleted = listener as (uri: string) => void;

				return () => {};
			},
		},
		sync: { notifySpaceDeleted: (uri: string) => forgotten.push(uri) },
		authzChanges: {
			publish: (change: { community: string }) => authzChanges.push(change.community),
		},
		voice: { presenceOf: (did: string) => voicePresence.get(did) },
		deliveries: {
			enqueue: async (recipient: string, method: string, body: Record<string, unknown>) => {
				queuedDeliveries.push({ recipient, method, body });

				return 1;
			},
			run: async () => {
				deliveryRuns += 1;

				return 0;
			},
			elsewhere: async () => new Set<string>(),
		},
		projections: { now: () => new Date().toISOString() },
		writer: {
			put: async (community: string, write: { space: string; record: Record<string, unknown> }) => {
				threadWrites.push({ community, space: write.space, record: write.record });
			},
		},
	} as unknown as AppContext;

	const events = {
		publishToChannel: (space: string, frame: ChannelFrame) =>
			published.push({ space, frame: typeof frame === "function" ? frame(VIEWER) : frame }),
		publishToCommunity: (community: string, frame: ServerFrame) =>
			published.push({ space: community, frame }),
		publishToUser: (did: string, frame: ServerFrame) => published.push({ space: did, frame }),
		publishToCommunityViewers: async (
			community: string,
			render: (did: string) => Promise<ServerFrame | null>,
		) => {
			const frame = await render(VIEWER);

			if (frame) {
				published.push({ space: community, frame });
			}
		},
		publishToBridges: async () => {},
		channelChanged: (community: string, space: string, event: "update" | "delete") =>
			published.push({
				space,
				frame: {
					$type: "social.colibri.beta.sync.defs#channelEvent",
					event,
					community,
					space,
				},
			}),
		communityDeleted: (community: string) => {
			communityDeletes.push(community);

			published.push({
				space: community,
				frame: {
					$type: "social.colibri.beta.sync.defs#communityEvent",
					event: "delete",
					community,
				},
			});
		},
	} as unknown as EventServer;

	await database.db.insert(database.tables.communities).values({
		did: COMMUNITY,
		name: "Test Community",
		labelers: [LABELER],
		profileSpace: "at://community/profile",
		configSpace: "at://community/configuration",
		membersSpace: "at://community/members",
		moderationSpace: "at://community/moderation",
		indexedAt: NOW,
	});

	await database.db.insert(database.tables.channels).values({
		space: SPACE,
		community: COMMUNITY,
		spaceType: SPACE_TYPES.channelText,
		skey: CHANNEL_SKEY,
		name: "general",
	});

	bus = memoryBus<EventMessage>("test", {
		warn: () => {},
		error: (fields: { err?: unknown }) => busErrors.push(fields.err),
	});

	const deliver = eventDelivery({ ctx, events, authz: () => {} });

	bus.subscribe((delivery) => {
		delivering = deliver(delivery);

		return delivering;
	});

	(ctx as { announce: AppContext["announce"] }).announce = busAnnouncer(bus);

	disconnect = connectPipeline({ ctx });
});

afterEach(async () => {
	stalledIndexing.enabled = false;
	await disconnect();
	await bus.close();
	await delivering;
	await database.destroy();
	expect(busErrors.splice(0)).toEqual([]);
});

describe("connectPipeline", () => {
	it("publishes a hydrated message with its labels", async () => {
		const rkey = nextTid();

		await putMessageRow(rkey);
		await putLabelRow(rkey, "spoiler");

		emit(messageChange(rkey));
		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));

		const frame = framesOfType("messageEvent")[0]?.frame;

		expect(frame).toMatchObject({ event: "create", channel: SPACE });

		const message = frame?.message as { rkey: string; text: string; labels: unknown[] };

		expect(message).toMatchObject({ rkey, text: "hello" });
		expect(message.labels).toEqual([expect.objectContaining({ src: LABELER, val: "spoiler" })]);
	});

	it("finishes a change it's working on before it counts as disconnected", async () => {
		const rkey = nextTid();
		const announced = vi.spyOn(ctx.announce, "message");

		await putMessageRow(rkey);
		emit(messageChange(rkey));

		expect(announced).not.toHaveBeenCalled();

		await disconnect();

		expect(announced).toHaveBeenCalledTimes(1);
	});

	it("publishes a message the read replica hasn't replayed yet", async () => {
		const replica = await openTestDatabase();

		try {
			disconnect();

			disconnect = connectPipeline({
				ctx: { ...ctx, database: laggingReplica(replica, () => false) },
			});

			const rkey = nextTid();

			await putAttachedMessageRow(rkey);

			emit(messageChange(rkey));
			await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));

			expect(framesOfType("messageEvent")[0]?.frame.message).toMatchObject({
				rkey,
				attachments: [expect.objectContaining({ mimeType: "image/png" })],
			});
		} finally {
			await replica.destroy();
		}
	});

	it("keeps the attachments in a notification once a lagging replica catches up", async () => {
		const replica = await openTestDatabase();
		let caughtUp = false;

		indexing.onStart = () => {
			caughtUp = true;
		};

		try {
			disconnect();

			disconnect = connectPipeline({
				ctx: { ...ctx, database: laggingReplica(replica, () => caughtUp) },
			});

			const mentioned = "did:plc:mentionedmentionedment";

			await database.db.insert(database.tables.members).values([
				{ community: COMMUNITY, did: AUTHOR, roles: [], joinedAt: NOW },
				{ community: COMMUNITY, did: mentioned, roles: [], joinedAt: NOW },
			]);

			const rkey = nextTid();

			await putAttachedMessageRow(rkey);

			const change = messageChange(rkey);
			const put = change.puts[0] as { value: Record<string, unknown> };

			put.value.facets = [mentionFacet(mentioned)];

			emit(change);
			await vi.waitFor(() => expect(framesOfType("notificationEvent")).toHaveLength(1));

			const notification = framesOfType("notificationEvent")[0]?.frame.notification as {
				message: { rkey: string; text: string; attachments: unknown[] };
			};

			expect(notification.message).toMatchObject({ rkey, text: "look at this" });
			expect(notification.message.attachments).toHaveLength(1);
		} finally {
			indexing.onStart = () => {};
			await replica.destroy();
		}
	});

	it("publishes the message before notification indexing settles", async () => {
		const rkey = nextTid();

		await putMessageRow(rkey);
		stalledIndexing.enabled = true;

		emit(messageChange(rkey));

		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));
	});

	it("publishes the visible message of a batch and withholds the hidden one", async () => {
		const hiddenRkey = nextTid();
		const visibleRkey = nextTid();

		await putMessageRow(hiddenRkey, "spam");
		await putMessageRow(visibleRkey, "fine");
		await putLabelRow(hiddenRkey, "hidden");

		const change = messageChange(hiddenRkey);

		emit({ ...change, puts: [...change.puts, ...messageChange(visibleRkey).puts] });

		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));

		expect(framesOfType("messageEvent")[0]?.frame.message).toMatchObject({
			rkey: visibleRkey,
			text: "fine",
		});
	});

	it("publishes a labelEvent when a label lands", async () => {
		const rkey = nextTid();

		await putMessageRow(rkey);

		emit(labelChange(rkey, "hidden", false));
		await vi.waitFor(() => expect(framesOfType("labelEvent")).toHaveLength(1));

		expect(framesOfType("labelEvent")[0]?.frame).toMatchObject({
			event: "create",
			space: SPACE,
			val: "hidden",
			src: LABELER,
			subject: { did: AUTHOR, rkey },
		});
	});

	it("re-publishes the message when a hidden label is negated", async () => {
		const rkey = nextTid();

		await putMessageRow(rkey);

		emit(labelChange(rkey, "hidden", true));
		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));

		expect(framesOfType("labelEvent")[0]?.frame).toMatchObject({ event: "negate" });
		expect(framesOfType("messageEvent")[0]?.frame.message).toMatchObject({ rkey });
	});

	describe("labels on a moved message", () => {
		const putMovedMessage = async () => {
			const rkey = nextTid();

			await putMessageRow(rkey);

			await database.db.insert(database.tables.labels).values({
				space: SPACE,
				src: COMMUNITY,
				rkey: nextTid(),
				subjectDid: AUTHOR,
				subjectCollection: COLLECTIONS.message,
				subjectRkey: rkey,
				val: LABEL_VALUES.moved,
				negated: false,
				destination: OTHER_SPACE,
				batch: nextTid(),
				createdAt: NOW,
			});

			return rkey;
		};

		it("publishes a hidden label where the message is shown", async () => {
			const rkey = await putMovedMessage();

			emit(labelChange(rkey, "hidden", false));
			await vi.waitFor(() => expect(framesOfType("labelEvent")).toHaveLength(2));

			expect(framesOfType("labelEvent").map(({ space, frame }) => [space, frame.space])).toEqual([
				[SPACE, SPACE],
				[OTHER_SPACE, OTHER_SPACE],
			]);
		});

		it("brings an unhidden message back only where it is shown", async () => {
			const rkey = await putMovedMessage();

			emit(labelChange(rkey, "hidden", true));
			await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));
			await disconnect();

			expect(framesOfType("messageEvent")).toEqual([
				{
					space: OTHER_SPACE,
					frame: expect.objectContaining({
						channel: OTHER_SPACE,
						message: expect.objectContaining({ rkey, channel: SPACE }),
					}),
				},
			]);
		});

		it("publishes the move itself only in the original channel", async () => {
			const rkey = await putMovedMessage();

			emit(labelChange(rkey, LABEL_VALUES.moved, false));
			await vi.waitFor(() => expect(framesOfType("labelEvent")).toHaveLength(1));
			await disconnect();

			expect(framesOfType("labelEvent").map((entry) => entry.space)).toEqual([SPACE]);
		});
	});

	it("signs an attachment's media link for each subscriber", async () => {
		const rkey = nextTid();

		await putAttachedMessageRow(rkey);

		emit(messageChange(rkey));
		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));

		const message = framesOfType("messageEvent")[0]?.frame.message as {
			attachments: { url: string }[];
		};

		const url = new URL(message.attachments[0]?.url as string);

		expect(url.searchParams.get("viewer")).toBe(VIEWER);

		expect(
			verifyMediaGrant(
				SIGNING_KEY,
				{ did: AUTHOR, cid: ATTACHMENT_CID, space: SPACE, viewer: VIEWER },
				Number(url.searchParams.get("exp")),
				url.searchParams.get("sig") as string,
				Math.floor(Date.now() / 1000),
			),
		).toBe(true);
	});

	it("sends the full message with its signed attachments in the notification", async () => {
		const mentioned = "did:plc:mentionedmentionedment";

		await database.db.insert(database.tables.members).values([
			{ community: COMMUNITY, did: AUTHOR, roles: [], joinedAt: NOW },
			{ community: COMMUNITY, did: mentioned, roles: [], joinedAt: NOW },
		]);

		const rkey = nextTid();

		await putAttachedMessageRow(rkey);

		const change = messageChange(rkey);
		const put = change.puts[0] as { value: Record<string, unknown> };

		put.value.facets = [mentionFacet(mentioned)];

		emit(change);
		await vi.waitFor(() => expect(framesOfType("notificationEvent")).toHaveLength(1));

		const [entry] = framesOfType("notificationEvent");

		const notification = entry?.frame.notification as {
			message: { rkey: string; attachments: { url: string }[] };
		};

		expect(entry?.space).toBe(mentioned);
		expect(notification.message.rkey).toBe(rkey);
		expect(notification.message.attachments).toHaveLength(1);

		const url = new URL(notification.message.attachments[0]?.url as string);

		expect(url.searchParams.get("viewer")).toBe(mentioned);

		await vi.waitFor(() => expect(pushed.notifiedMessages).toHaveLength(1));

		const [pushedMessage] = pushed.notifiedMessages as {
			attachments: { mimeType: string; url: string }[];
		}[];

		expect(pushedMessage?.attachments).toEqual([
			{ mimeType: "image/png", url: notification.message.attachments[0]?.url },
		]);
	});

	it("never notifies or publishes a message the time guard refuses", async () => {
		const mentioned = "did:plc:mentionedmentionedment";

		await database.db.insert(database.tables.members).values([
			{ community: COMMUNITY, did: AUTHOR, roles: [], joinedAt: NOW },
			{ community: COMMUNITY, did: mentioned, roles: [], joinedAt: NOW },
		]);

		const refused = messageChange(nextTid());
		const refusedPut = refused.puts[0] as { value: Record<string, unknown> };

		refusedPut.value.createdAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
		refusedPut.value.facets = [mentionFacet(mentioned)];

		const accepted = nextTid();
		const change = messageChange(accepted);

		(change.puts[0] as { value: Record<string, unknown> }).value.facets = [mentionFacet(mentioned)];
		await putMessageRow(accepted, "hello");

		emit(refused);
		emit(change);
		await vi.waitFor(() => expect(framesOfType("notificationEvent")).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 50));

		const [entry, ...rest] = framesOfType("notificationEvent");

		expect(rest).toHaveLength(0);

		const notification = entry?.frame.notification as { message: { rkey: string } } | undefined;

		expect(notification?.message.rkey).toBe(accepted);
		expect(pushed.notified).toEqual([mentioned]);
	});

	it("never notifies or publishes a message a recovery replayed unchanged", async () => {
		const mentioned = "did:plc:mentionedmentionedment";

		await database.db.insert(database.tables.members).values([
			{ community: COMMUNITY, did: AUTHOR, roles: [], joinedAt: NOW },
			{ community: COMMUNITY, did: mentioned, roles: [], joinedAt: NOW },
		]);

		const replayed = messageChange(nextTid());
		const replayedPut = replayed.puts[0] as { value: Record<string, unknown>; replayed?: boolean };

		replayedPut.value.facets = [mentionFacet(mentioned)];
		replayedPut.replayed = true;

		const accepted = nextTid();
		const change = messageChange(accepted);

		(change.puts[0] as { value: Record<string, unknown> }).value.facets = [mentionFacet(mentioned)];
		await putMessageRow(accepted, "hello");

		emit(replayed);
		emit(change);
		await vi.waitFor(() => expect(framesOfType("notificationEvent")).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(framesOfType("messageEvent")).toHaveLength(1);

		const [entry, ...rest] = framesOfType("notificationEvent");

		expect(rest).toHaveLength(0);

		const notification = entry?.frame.notification as { message: { rkey: string } } | undefined;

		expect(notification?.message.rkey).toBe(accepted);
		expect(pushed.notified).toEqual([mentioned]);
	});

	it("projects a month-old message a recovery found without streaming or notifying it", async () => {
		const mentioned = "did:plc:mentionedmentionedment";

		await database.db.insert(database.tables.members).values([
			{ community: COMMUNITY, did: AUTHOR, roles: [], joinedAt: NOW },
			{ community: COMMUNITY, did: mentioned, roles: [], joinedAt: NOW },
		]);

		const old = firstTidAt(Date.now() - 30 * 24 * 60 * 60 * 1000);
		const recovered = messageChange(old);

		const recoveredPut = recovered.puts[0] as {
			value: Record<string, unknown>;
			recovered?: boolean;
		};

		recoveredPut.value.facets = [mentionFacet(mentioned)];
		recoveredPut.recovered = true;

		const fresh = nextTid();
		const freshRecovered = messageChange(fresh);

		(freshRecovered.puts[0] as { recovered?: boolean }).recovered = true;
		await putMessageRow(old, "hello");
		await putMessageRow(fresh, "hello");

		emit(recovered);
		emit(freshRecovered);
		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 50));

		const [entry] = framesOfType("messageEvent");

		expect(entry?.frame.message).toMatchObject({ rkey: fresh });

		const notified = framesOfType("notificationEvent").map(
			(notification) =>
				(notification.frame.notification as { message: { rkey: string } }).message.rkey,
		);

		expect(notified).not.toContain(old);

		const stored = (await notificationsFor(mentioned)).map((row) => row.messageRkey);

		expect(stored).not.toContain(old);
	});

	it("queues each notification for the recipient's other AppViews", async () => {
		const mentioned = "did:plc:mentionedmentionedment";

		await database.db.insert(database.tables.members).values([
			{ community: COMMUNITY, did: AUTHOR, roles: [], joinedAt: NOW },
			{ community: COMMUNITY, did: mentioned, roles: [], joinedAt: NOW },
		]);

		const rkey = nextTid();
		const change = messageChange(rkey);

		(change.puts[0] as { value: Record<string, unknown> }).value.facets = [mentionFacet(mentioned)];
		await putMessageRow(rkey, "hello");

		emit(change);
		await vi.waitFor(() => expect(deliveryRuns).toBeGreaterThan(0));

		expect(queuedDeliveries).toEqual([
			{
				recipient: mentioned,
				method: "social.colibri.beta.federation.deliverNotification",
				body: expect.objectContaining({
					recipient: mentioned,
					notification: expect.objectContaining({ kind: "mention", community: COMMUNITY }),
				}),
			},
		]);
	});

	it("never notifies a mention that only appears inside a forwarded snapshot", async () => {
		const mentioned = "did:plc:mentionedmentionedment";

		await database.db.insert(database.tables.members).values([
			{ community: COMMUNITY, did: AUTHOR, roles: [], joinedAt: NOW },
			{ community: COMMUNITY, did: mentioned, roles: [], joinedAt: NOW },
		]);

		await database.db.insert(database.tables.pushSubscriptions).values({
			id: "push-mentioned",
			actor: mentioned,
			provider: "fcm",
			platform: "android",
			token: "token-mentioned",
			createdAt: NOW,
		});

		const rkey = nextTid();

		await database.db.insert(database.tables.actorSettings).values({
			did: mentioned,
			notificationLevel: "all",
		});

		await putForwardedMessageRow(rkey, mentioned);

		emit(forwardedMessageChange(rkey, mentioned));
		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));
		await vi.waitFor(async () => expect(await notificationsFor(mentioned)).not.toHaveLength(0));

		const kinds = (await notificationsFor(mentioned)).map((row) => row.kind);

		expect(kinds).not.toContain("mention");
	});

	it("reports a message a bridge imported as changed history without notifying", async () => {
		const mentioned = "did:plc:mentionedmentionedment";

		await database.db.insert(database.tables.members).values([
			{ community: COMMUNITY, did: AUTHOR, roles: [], joinedAt: NOW },
			{ community: COMMUNITY, did: mentioned, roles: [], joinedAt: NOW },
		]);

		const imported = nextTid();
		const live = nextTid();

		await putMessageRow(imported);
		await putMessageRow(live);

		emit({
			space: SPACE,
			author: AUTHOR,
			puts: [
				{
					collection: COLLECTIONS.message,
					rkey: imported,
					cid: "bafyreictestimported",
					value: {
						$type: COLLECTIONS.message,
						text: "@",
						facets: [mentionFacet(mentioned)],
						createdAt: NOW,
						bridged: {
							registration: "3lkregistration",
							platform: "test",
							remoteId: "1",
							name: "Nelly",
							imported: true,
						},
					},
				},
			],
			deletes: [],
		});

		emit(messageChange(live));
		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));

		disconnect();
		await vi.waitFor(() => expect(framesOfType("historyEvent")).toHaveLength(1));

		expect(framesOfType("historyEvent")[0]?.frame).toMatchObject({
			channel: SPACE,
			oldest: imported,
			newest: imported,
		});

		expect(framesOfType("messageEvent").map((entry) => entry.frame)).toEqual([
			expect.objectContaining({ message: expect.objectContaining({ rkey: live }) }),
		]);

		const kinds = (await notificationsFor(mentioned)).map((row) => row.kind);

		expect(kinds).not.toContain("mention");
	});

	it("serves a forwarded snapshot with its source resolved", async () => {
		await database.db.insert(database.tables.channels).values({
			space: OTHER_SPACE,
			community: COMMUNITY,
			spaceType: SPACE_TYPES.channelText,
			skey: "3lkpipelineother",
			name: "off-topic",
		});

		const rkey = nextTid();

		await putForwardedMessageRow(rkey, VIEWER);

		emit(forwardedMessageChange(rkey, VIEWER));
		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));

		const message = framesOfType("messageEvent")[0]?.frame.message as {
			forward: { text: string; sourceName?: string; sourceCommunity?: string };
		};

		expect(message.forward).toMatchObject({
			text: "the original",
			sourceName: "off-topic",
			sourceCommunity: COMMUNITY,
		});
	});

	it("signs a forwarded snapshot's attachment for each subscriber", async () => {
		const rkey = nextTid();

		await putForwardedMessageRow(rkey, VIEWER, [
			{
				blob: { ref: { $link: ATTACHMENT_CID }, mimeType: "image/png", size: 1234 },
				name: "cat.png",
			},
		]);

		emit(forwardedMessageChange(rkey, VIEWER));
		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));

		const message = framesOfType("messageEvent")[0]?.frame.message as {
			forward: { attachments: { url: string }[] };
		};

		const url = new URL(message.forward.attachments[0]?.url as string);

		expect(url.searchParams.get("viewer")).toBe(VIEWER);

		expect(
			verifyMediaGrant(
				SIGNING_KEY,
				{ did: AUTHOR, cid: ATTACHMENT_CID, space: SPACE, viewer: VIEWER },
				Number(url.searchParams.get("exp")),
				url.searchParams.get("sig") as string,
				Math.floor(Date.now() / 1000),
			),
		).toBe(true);
	});

	it("publishes a message at once and again once its link preview resolves", async () => {
		const rkey = nextTid();
		const tenor = "https://tenor.com/view/touhou-fumo-plushie-plush-hello-gif-21004226";

		const facets = [
			{
				index: { byteStart: 0, byteEnd: tenor.length },
				features: [{ $type: "social.colibri.beta.richtext.facet#link", uri: tenor }],
			},
		];

		await putMessageRow(rkey, tenor);

		await database.db
			.update(database.tables.messages)
			.set({ facets })
			.where(eq(database.tables.messages.rkey, rkey));

		emit({
			space: SPACE,
			author: AUTHOR,
			puts: [
				{
					collection: COLLECTIONS.message,
					rkey,
					cid: "bafyreictestlink",
					value: { $type: COLLECTIONS.message, text: tenor, facets, createdAt: NOW },
				},
			],
			deletes: [],
		});

		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));

		const created = framesOfType("messageEvent")[0]?.frame;

		expect(created).toMatchObject({ event: "create" });
		expect(created?.message).toMatchObject({ embeds: undefined });

		releasePreview();
		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(2));

		const update = framesOfType("messageEvent")[1]?.frame;

		expect(update).toMatchObject({ event: "update", channel: SPACE });

		expect(update?.message).toHaveProperty("embeds", [
			expect.objectContaining({ uri: tenor, siteName: "Tenor" }),
		]);
	});

	it("republishes a message whose link preview resolves before the create is announced", async () => {
		instantPreview = true;

		const rkey = nextTid();
		const link = "https://example.com/fast-preview";

		const facets = [
			{
				index: { byteStart: 0, byteEnd: link.length },
				features: [{ $type: "social.colibri.beta.richtext.facet#link", uri: link }],
			},
		];

		await putMessageRow(rkey, link);

		await database.db
			.update(database.tables.messages)
			.set({ facets })
			.where(eq(database.tables.messages.rkey, rkey));

		emit({
			space: SPACE,
			author: AUTHOR,
			puts: [
				{
					collection: COLLECTIONS.message,
					rkey,
					cid: "bafyreictestfastlink",
					value: { $type: COLLECTIONS.message, text: link, facets, createdAt: NOW },
				},
			],
			deletes: [],
		});

		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(2));

		const [created, update] = framesOfType("messageEvent").map((entry) => entry.frame);

		expect(created).toMatchObject({ event: "create" });
		expect(created?.message).toMatchObject({ embeds: undefined });
		expect(update).toMatchObject({ event: "update", channel: SPACE });

		expect(update?.message).toHaveProperty("embeds", [
			expect.objectContaining({ uri: link, siteName: "Tenor" }),
		]);
	});

	it("publishes a bare reference on delete", async () => {
		const rkey = nextTid();

		emit({
			space: SPACE,
			author: AUTHOR,
			puts: [],
			deletes: [{ collection: COLLECTIONS.message, rkey }],
		});

		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));

		expect(framesOfType("messageEvent")[0]?.frame).toMatchObject({
			event: "delete",
			subject: { did: AUTHOR, rkey },
			subjectUri: `${SPACE}/${AUTHOR}/${COLLECTIONS.message}/${rkey}`,
		});
	});

	it("asks the recipient's other AppViews to drop a deleted message's notification", async () => {
		const rkey = nextTid();

		await notifyRemoteReader(rkey);

		emit({
			space: SPACE,
			author: AUTHOR,
			puts: [],
			deletes: [{ collection: COLLECTIONS.message, rkey }],
		});

		await vi.waitFor(() => expect(queuedOf("retract")).toHaveLength(1));

		expect(queuedOf("retract")[0]?.body).toEqual({
			recipient: REMOTE_READER,
			message: `${SPACE}/${AUTHOR}/${COLLECTIONS.message}/${rkey}`,
		});
	});

	it("asks the recipient's other AppViews to drop a hidden message's notification", async () => {
		const rkey = nextTid();

		await putMessageRow(rkey);
		await notifyRemoteReader(rkey);

		emit(labelChange(rkey, "hidden", false));

		await vi.waitFor(() => expect(queuedOf("retract")).toHaveLength(1));

		expect(queuedOf("retract")[0]?.body).toMatchObject({
			recipient: REMOTE_READER,
		});
	});

	it("publishes a reaction with the target's record uri, preferring the uri", async () => {
		const rkey = nextTid();
		const target = nextTid();

		emit({
			space: SPACE,
			author: AUTHOR,
			puts: [
				{
					collection: COLLECTIONS.reaction,
					rkey,
					cid: "bafyreireaction",
					value: {
						$type: COLLECTIONS.reaction,
						emoji: "👍",
						target: { did: AUTHOR, rkey: nextTid() },
						uri: `${SPACE}/${OTHER_AUTHOR}/${COLLECTIONS.message}/${target}`,
					},
				},
			],
			deletes: [],
		});

		await vi.waitFor(() => expect(framesOfType("reactionEvent")).toHaveLength(1));

		expect(framesOfType("reactionEvent")[0]?.frame).toMatchObject({
			event: "create",
			target: { did: OTHER_AUTHOR, rkey: target },
			uri: `${SPACE}/${OTHER_AUTHOR}/${COLLECTIONS.message}/${target}`,
			reaction: { did: AUTHOR, rkey },
			actor: AUTHOR,
			emoji: "👍",
		});
	});

	it("publishes a reaction delete from the removed record", async () => {
		const rkey = nextTid();
		const target = nextTid();

		emit({
			space: SPACE,
			author: AUTHOR,
			puts: [],
			deletes: [
				{
					collection: COLLECTIONS.reaction,
					rkey,
					previous: {
						$type: COLLECTIONS.reaction,
						emoji: "🎉",
						target: { did: OTHER_AUTHOR, rkey: target },
					},
				},
			],
		});

		await vi.waitFor(() => expect(framesOfType("reactionEvent")).toHaveLength(1));

		expect(framesOfType("reactionEvent")[0]?.frame).toMatchObject({
			event: "delete",
			target: { did: OTHER_AUTHOR, rkey: target },
			uri: `${SPACE}/${OTHER_AUTHOR}/${COLLECTIONS.message}/${target}`,
			reaction: { did: AUTHOR, rkey },
			emoji: "🎉",
		});
	});

	it("stays quiet about a reaction delete whose record was never stored", async () => {
		emit({
			space: SPACE,
			author: AUTHOR,
			puts: [],
			deletes: [{ collection: COLLECTIONS.reaction, rkey: nextTid() }],
		});

		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(framesOfType("reactionEvent")).toHaveLength(0);
	});
});

describe("bridge route echoes", () => {
	const BRIDGED = {
		registration: "3lkregistration",
		platform: "test",
		remoteId: "1",
		name: "Nelly",
	};

	const settle = () => {
		return new Promise((resolve) => setTimeout(resolve, 50));
	};

	it("leaves a live bridged message to the route that announced it and still notifies", async () => {
		const mentioned = "did:plc:mentionedmentionedment";
		const rkey = nextTid();

		await database.db
			.insert(database.tables.members)
			.values([{ community: COMMUNITY, did: mentioned, roles: [], joinedAt: NOW }]);

		await database.db.insert(database.tables.messages).values({
			space: SPACE,
			author: COMMUNITY,
			rkey,
			placement: rkey,
			community: COMMUNITY,
			text: "@",
			createdAt: NOW,
			fromLegacyRepo: false,
			indexedAt: NOW,
		});

		emit({
			space: SPACE,
			author: COMMUNITY,
			puts: [
				{
					collection: COLLECTIONS.message,
					rkey,
					cid: "bafyreicbridged",
					value: {
						$type: COLLECTIONS.message,
						text: "@",
						facets: [mentionFacet(mentioned)],
						createdAt: NOW,
						bridged: BRIDGED,
					},
				},
			],
			deletes: [],
		});

		await vi.waitFor(async () => expect(await notificationsFor(mentioned)).not.toHaveLength(0));
		expect(framesOfType("messageEvent")).toHaveLength(0);
	});

	it("leaves a live bridged reaction and its removal to the route", async () => {
		const rkey = nextTid();

		const reaction = {
			$type: COLLECTIONS.reaction,
			emoji: "👍",
			target: { did: AUTHOR, rkey: nextTid() },
			bridged: BRIDGED,
		};

		emit({
			space: SPACE,
			author: COMMUNITY,
			puts: [{ collection: COLLECTIONS.reaction, rkey, cid: "bafyreicreaction", value: reaction }],
			deletes: [],
		});

		emit({
			space: SPACE,
			author: COMMUNITY,
			puts: [],
			deletes: [{ collection: COLLECTIONS.reaction, rkey, previous: reaction }],
		});

		await settle();

		expect(framesOfType("reactionEvent")).toHaveLength(0);
	});

	it("leaves a community message delete the route already announced", async () => {
		emit({
			space: SPACE,
			author: COMMUNITY,
			puts: [],
			deletes: [{ collection: COLLECTIONS.message, rkey: nextTid() }],
		});

		await settle();

		expect(framesOfType("messageEvent")).toHaveLength(0);
	});

	it("still streams a community message delete that was never bridged", async () => {
		const rkey = nextTid();

		emit({
			space: SPACE,
			author: COMMUNITY,
			puts: [],
			deletes: [
				{
					collection: COLLECTIONS.message,
					rkey,
					previous: { $type: COLLECTIONS.message, text: "hi", createdAt: NOW },
				},
			],
		});

		await vi.waitFor(() => expect(framesOfType("messageEvent")).toHaveLength(1));

		expect(framesOfType("messageEvent")[0]?.frame).toMatchObject({
			event: "delete",
			subject: { did: COMMUNITY, rkey },
		});
	});
});

describe("configuration events", () => {
	const CONFIG_SPACE = `at:space/${COMMUNITY}/${SPACE_TYPES.communityConfiguration}/self`;

	it("tells the channel's readers that its record landed", async () => {
		emit({
			space: SPACE,
			author: COMMUNITY,
			puts: [
				{
					collection: COLLECTIONS.channel,
					rkey: "self",
					cid: "bafyreictestchannel",
					value: { $type: COLLECTIONS.channel, name: "general" },
				},
			],
			deletes: [],
		});

		await vi.waitFor(() => expect(framesOfType("channelEvent")).toHaveLength(1));

		expect(framesOfType("channelEvent")[0]).toMatchObject({
			space: SPACE,
			frame: { event: "update", community: COMMUNITY, space: SPACE },
		});
	});

	it("tells the community a category record landed", async () => {
		const rkey = nextTid();

		emit({
			space: CONFIG_SPACE,
			author: COMMUNITY,
			puts: [
				{
					collection: COLLECTIONS.category,
					rkey,
					cid: "bafyreictestcategory",
					value: { $type: COLLECTIONS.category, name: "Text channels", channelOrder: [] },
				},
			],
			deletes: [],
		});

		await vi.waitFor(() => expect(framesOfType("categoryEvent")).toHaveLength(1));

		expect(framesOfType("categoryEvent")[0]?.frame).toMatchObject({
			event: "update",
			community: COMMUNITY,
		});
	});

	it("names the channel that went when its space is deleted", async () => {
		emitSpaceDeleted(SPACE);
		await vi.waitFor(() => expect(framesOfType("channelEvent")).toHaveLength(1));

		expect(framesOfType("channelEvent")[0]?.frame).toMatchObject({
			event: "delete",
			community: COMMUNITY,
			space: SPACE,
		});
	});

	it("says nothing when a community's own space is deleted", async () => {
		emitSpaceDeleted(CONFIG_SPACE);

		expect(framesOfType("channelEvent")).toHaveLength(0);
	});

	it("purges and announces a community whose profile space was deleted", async () => {
		const PROFILE_SPACE = `at:space/${COMMUNITY}/${SPACE_TYPES.communityProfile}/self`;

		emitSpaceDeleted(PROFILE_SPACE);
		await vi.waitFor(() => expect(communityDeletes).toEqual([COMMUNITY]));

		expect(authzChanges).toEqual([COMMUNITY]);
		expect(await database.db.select().from(database.tables.communities)).toEqual([]);
		expect(await database.db.select().from(database.tables.channels)).toEqual([]);
		expect(forgotten).toContain(SPACE);
	});

	it("stays quiet when the community row is already gone", async () => {
		const PROFILE_SPACE = `at:space/${COMMUNITY}/${SPACE_TYPES.communityProfile}/self`;

		await database.db.delete(database.tables.communities);

		emitSpaceDeleted(PROFILE_SPACE);
		await vi.waitFor(() => expect(framesOfType("channelEvent")).toHaveLength(0));

		expect(communityDeletes).toEqual([]);
		expect(authzChanges).toEqual([]);
	});
});

describe("personal space events", () => {
	const PREFERENCES = `at:space/${AUTHOR}/${SPACE_TYPES.actorPreferences}/self`;

	it("tells the actor's own devices when their preferences change", async () => {
		emit({
			space: PREFERENCES,
			author: AUTHOR,
			puts: [
				{
					collection: COLLECTIONS.settings,
					rkey: "self",
					cid: "bafyreictestsettings",
					value: { $type: COLLECTIONS.settings, notificationLevel: "all" },
				},
			],
			deletes: [],
		});

		await vi.waitFor(() => expect(framesOfType("preferencesEvent")).toHaveLength(1));

		expect(framesOfType("preferencesEvent")[0]?.space).toBe(AUTHOR);
	});

	it("tells the reader's other AppViews about a read that covers their notifications", async () => {
		await notifyRemoteReader("3lkaaaaaaaaa1", AUTHOR);
		await notifyRemoteReader("3lkaaaaaaaaa9", AUTHOR);

		emit({
			space: PREFERENCES,
			author: AUTHOR,
			puts: [
				{
					collection: COLLECTIONS.channelRead,
					rkey: COMMUNITY,
					cid: "bafyreictestread",
					value: {
						$type: COLLECTIONS.channelRead,
						community: COMMUNITY,
						cursors: [{ channel: CHANNEL_SKEY, cursor: "3lkaaaaaaaaa2" }],
					},
				},
			],
			deletes: [],
		});

		await vi.waitFor(() => expect(queuedOf("deliverRead")).toHaveLength(1));

		expect(queuedOf("deliverRead")[0]?.body).toEqual({
			recipient: AUTHOR,
			channel: SPACE,
			through: "3lkaaaaaaaaa2",
		});

		await vi.waitFor(async () => {
			const seen = (await database.db.select().from(database.tables.notifications)).map((row) => [
				row.messageRkey,
				row.seenAt !== null,
			]);

			expect(seen).toEqual(
				expect.arrayContaining([
					["3lkaaaaaaaaa1", true],
					["3lkaaaaaaaaa9", false],
				]),
			);
		});
	});

	it("tells the actor's own devices about read cursors that arrive through sync", async () => {
		await database.db.insert(database.tables.readCursors).values({
			did: AUTHOR,
			community: COMMUNITY,
			channel: CHANNEL_SKEY,
			cursor: "3lkaaaaaaaaa7",
		});

		emit({
			space: PREFERENCES,
			author: AUTHOR,
			puts: [
				{
					collection: COLLECTIONS.channelRead,
					rkey: COMMUNITY,
					cid: "bafyreictestread",
					value: {
						$type: COLLECTIONS.channelRead,
						community: COMMUNITY,
						cursors: [{ channel: CHANNEL_SKEY, cursor: "3lkaaaaaaaaa2" }],
					},
				},
			],
			deletes: [],
		});

		await vi.waitFor(() => expect(framesOfType("readCursorEvent")).toHaveLength(1));

		expect(pushed.readMoved).toEqual([
			[AUTHOR, COMMUNITY, [{ channel: CHANNEL_SKEY, cursor: "3lkaaaaaaaaa2" }]],
		]);

		expect(framesOfType("readCursorEvent")[0]).toEqual({
			space: AUTHOR,
			frame: {
				$type: "social.colibri.beta.sync.defs#readCursorEvent",
				community: COMMUNITY,
				cursors: [{ channel: CHANNEL_SKEY, cursor: "3lkaaaaaaaaa7" }],
			},
		});
	});
});

describe("thread follow events", () => {
	const THREAD_SKEY = "3lkthreadfollow";
	const THREAD = threadSpace(COMMUNITY, THREAD_SKEY);

	beforeEach(async () => {
		await database.db.insert(database.tables.members).values({
			community: COMMUNITY,
			did: AUTHOR,
			roles: [],
			joinedAt: NOW,
			nickname: null,
		});

		await database.db.insert(database.tables.threads).values({
			space: THREAD,
			community: COMMUNITY,
			channel: SPACE,
			skey: THREAD_SKEY,
			name: "release planning",
			createdBy: AUTHOR,
			createdAt: NOW,
			visibleToRoles: [],
			visibleToMembers: [],
			lastActivityAt: NOW,
			indexedAt: NOW,
		});
	});

	const followChange = (following: boolean): RepoChange => {
		return {
			space: THREAD,
			author: AUTHOR,
			puts: following
				? [
						{
							collection: COLLECTIONS.threadFollow,
							rkey: "self",
							cid: "bafyreictestfollow",
							value: { $type: COLLECTIONS.threadFollow, createdAt: NOW },
						},
					]
				: [],
			deletes: following ? [] : [{ collection: COLLECTIONS.threadFollow, rkey: "self" }],
		};
	};

	it("tells only the follower's own devices that they follow a thread", async () => {
		await database.db
			.insert(database.tables.threadFollows)
			.values({ space: THREAD, did: AUTHOR, createdAt: NOW });

		emit(followChange(true));
		await vi.waitFor(() => expect(framesOfType("threadEvent")).toHaveLength(1));

		const [entry] = framesOfType("threadEvent");

		expect(entry?.space).toBe(AUTHOR);

		expect(entry?.frame).toMatchObject({
			event: "update",
			community: COMMUNITY,
			channel: SPACE,
			thread: { space: THREAD, viewer: { following: true } },
		});
	});

	it("tells the follower's devices when they stop following", async () => {
		emit(followChange(false));
		await vi.waitFor(() => expect(framesOfType("threadEvent")).toHaveLength(1));

		expect(framesOfType("threadEvent")[0]?.frame).toMatchObject({
			thread: { space: THREAD, viewer: { following: false } },
		});
	});
});

describe("push updates for deleted and edited messages", () => {
	it("pushes a delete for a deleted message", async () => {
		emit({
			space: SPACE,
			author: AUTHOR,
			puts: [],
			deletes: [{ collection: COLLECTIONS.message, rkey: "3lkmsgdeleted" }],
		});

		await vi.waitFor(() =>
			expect(pushed.deleted).toEqual([{ space: SPACE, author: AUTHOR, rkey: "3lkmsgdeleted" }]),
		);
	});

	it("removes the notifications of a deleted message and tells their recipients", async () => {
		const rkey = nextTid();

		await database.db.insert(database.tables.notifications).values({
			id: nextTid(),
			recipient: VIEWER,
			kind: "reply",
			community: COMMUNITY,
			space: SPACE,
			author: AUTHOR,
			messageAuthor: AUTHOR,
			messageRkey: rkey,
			mentionRole: null,
			indexedAt: NOW,
			seenAt: null,
		});

		emit({
			space: SPACE,
			author: AUTHOR,
			puts: [],
			deletes: [{ collection: COLLECTIONS.message, rkey }],
		});

		await vi.waitFor(() => expect(pushed.deletedFor).toEqual([[VIEWER]]));

		expect(await database.db.select().from(database.tables.notifications)).toEqual([]);

		expect(framesOfType("seenEvent")).toEqual([
			{
				space: VIEWER,
				frame: expect.objectContaining({
					unread: 0,
					channel: SPACE,
					message: { did: AUTHOR, rkey },
				}),
			},
		]);
	});

	it("pushes an edit with the new text for an updated message, and nothing for a new one", async () => {
		const edited = nextTid();
		const fresh = nextTid();

		await putMessageRow(edited, "fixed");

		await database.db
			.update(database.tables.messages)
			.set({ updatedAt: NOW })
			.where(eq(database.tables.messages.rkey, edited));

		await putMessageRow(fresh, "new");
		emit(messageChange(fresh));

		emit({
			space: SPACE,
			author: AUTHOR,
			puts: [
				{
					collection: COLLECTIONS.message,
					rkey: edited,
					cid: "bafyreictestedit",
					value: { $type: COLLECTIONS.message, text: "fixed", createdAt: NOW, updatedAt: NOW },
				},
			],
			deletes: [],
		});

		await vi.waitFor(() => expect(pushed.edited).toHaveLength(1));

		expect(pushed.edited[0]).toMatchObject({
			message: { space: SPACE, author: AUTHOR, rkey: edited, text: "fixed" },
		});
	});

	it("pushes an edit for a raw record edit that carries no updatedAt", async () => {
		const edited = nextTid();

		await putMessageRow(edited, "fixed by hand");

		await database.db
			.update(database.tables.messages)
			.set({ updatedAt: NOW })
			.where(eq(database.tables.messages.rkey, edited));

		emit({
			space: SPACE,
			author: AUTHOR,
			puts: [
				{
					collection: COLLECTIONS.message,
					rkey: edited,
					cid: "bafyreictestrawedit",
					value: { $type: COLLECTIONS.message, text: "fixed by hand", createdAt: NOW },
				},
			],
			deletes: [],
		});

		await vi.waitFor(() => expect(pushed.edited).toHaveLength(1));

		expect(pushed.edited[0]).toMatchObject({
			message: { space: SPACE, author: AUTHOR, rkey: edited, text: "fixed by hand" },
		});
	});
});

describe("closed threads", () => {
	const THREAD_SKEY = "3lkthreadclosed";
	const THREAD = threadSpace(COMMUNITY, THREAD_SKEY);
	const CLOSED_AT = "2026-08-23T01:00:00.000Z";
	const LATER = "2026-08-23T02:00:00.000Z";

	beforeEach(async () => {
		await database.db.insert(database.tables.members).values({
			community: COMMUNITY,
			did: AUTHOR,
			roles: [],
			joinedAt: NOW,
			nickname: null,
		});

		await database.db.insert(database.tables.threads).values({
			space: THREAD,
			community: COMMUNITY,
			channel: SPACE,
			skey: THREAD_SKEY,
			name: "release planning",
			createdBy: AUTHOR,
			createdAt: NOW,
			visibleToRoles: [],
			visibleToMembers: [],
			closedAt: CLOSED_AT,
			locked: true,
			lastActivityAt: NOW,
			indexedAt: NOW,
		});
	});

	const threadMessage = (createdAt: string, updatedAt?: string): RepoChange => {
		return {
			space: THREAD,
			author: AUTHOR,
			puts: [
				{
					collection: COLLECTIONS.message,
					rkey: nextTid(),
					cid: "bafyreicthreadmsg",
					value: {
						$type: COLLECTIONS.message,
						text: "back again",
						createdAt,
						...(updatedAt ? { updatedAt } : {}),
					},
				},
			],
			deletes: [],
		};
	};

	it("reopens a closed thread when someone posts in it and keeps the lock", async () => {
		emit(threadMessage(LATER));
		await vi.waitFor(() => expect(threadWrites).toHaveLength(1));

		const [write] = threadWrites;

		expect(write).toMatchObject({ community: COMMUNITY, space: THREAD });
		expect(write?.record.closedAt).toBeUndefined();
		expect(write?.record.locked).toBe(true);
		expect(write?.record.name).toBe("release planning");
	});

	it("leaves the thread closed for edits and for messages written before it closed", async () => {
		const before = threadMessage(NOW);
		const edit = threadMessage(NOW, LATER);
		const reopening = threadMessage(LATER);

		emit(before);
		emit(edit);
		emit(reopening);
		await vi.waitFor(() => expect(threadWrites).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(threadWrites).toHaveLength(1);
	});

	it("leaves the thread closed for a message dated in the future", async () => {
		const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();

		emit(threadMessage(future));
		emit(threadMessage(LATER));
		await vi.waitFor(() => expect(threadWrites).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(threadWrites).toHaveLength(1);
	});
});

describe("voice channel pushes", () => {
	const VOICE_SKEY = "3lkpipelinevoice";
	const VOICE = channelSpace(COMMUNITY, SPACE_TYPES.channelVoice, VOICE_SKEY);
	const LISTENER = "did:plc:listenerlistenerlistenerl";
	const ELSEWHERE = "did:plc:elsewhereelsewhereelsewh";

	beforeEach(async () => {
		await database.db.insert(database.tables.channels).values({
			space: VOICE,
			community: COMMUNITY,
			spaceType: SPACE_TYPES.channelVoice,
			skey: VOICE_SKEY,
			name: "lounge",
		});

		await database.db.insert(database.tables.roles).values({
			community: COMMUNITY,
			rkey: "3lkvoicechat",
			name: "Voice chat",
			permissions: ["voice.chat"],
			position: 1,
		});

		await database.db.insert(database.tables.members).values([
			{ community: COMMUNITY, did: AUTHOR, roles: [], joinedAt: NOW },
			{ community: COMMUNITY, did: LISTENER, roles: ["3lkvoicechat"], joinedAt: NOW },
			{ community: COMMUNITY, did: ELSEWHERE, roles: ["3lkvoicechat"], joinedAt: NOW },
		]);
	});

	const mentionBoth = (space: string): RepoChange => {
		return {
			space,
			author: AUTHOR,
			puts: [
				{
					collection: COLLECTIONS.message,
					rkey: nextTid(),
					cid: "bafyreicvoicemsg",
					value: {
						$type: COLLECTIONS.message,
						text: "ab",
						createdAt: NOW,
						facets: [
							mentionFacet(LISTENER),
							{ ...mentionFacet(ELSEWHERE), index: { byteStart: 1, byteEnd: 2 } },
						],
					},
				},
			],
			deletes: [],
		};
	};

	const emitMentionBoth = async (space: string) => {
		const change = mentionBoth(space);
		const rkey = change.puts[0]?.rkey ?? "";

		await database.db.insert(database.tables.messages).values({
			space,
			author: AUTHOR,
			rkey,
			placement: rkey,
			community: COMMUNITY,
			text: "ab",
			createdAt: NOW,
			indexedAt: NOW,
		});

		emit(change);
	};

	it("notifies about a voice channel message without pushing it to anyone", async () => {
		voicePresence.set(LISTENER, VOICE);

		voicePresence.set(
			ELSEWHERE,
			channelSpace(COMMUNITY, SPACE_TYPES.channelVoice, "3lkothervoice"),
		);

		await emitMentionBoth(VOICE);

		await vi.waitFor(() =>
			expect(
				framesOfType("notificationEvent")
					.map((entry) => entry.space)
					.sort(),
			).toEqual([ELSEWHERE, LISTENER].sort()),
		);

		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(pushed.notified).toEqual([]);
	});

	it("holds back every push for a voice channel edit", async () => {
		const edited = nextTid();

		voicePresence.set(LISTENER, VOICE);

		await database.db.insert(database.tables.messages).values({
			space: VOICE,
			author: AUTHOR,
			rkey: edited,
			placement: edited,
			community: COMMUNITY,
			text: "after",
			createdAt: NOW,
			updatedAt: NOW,
			fromLegacyRepo: false,
			indexedAt: NOW,
		});

		emit({
			space: VOICE,
			author: AUTHOR,
			puts: [
				{
					collection: COLLECTIONS.message,
					rkey: edited,
					cid: "bafyreicvoiceedit",
					value: { $type: COLLECTIONS.message, text: "after", createdAt: NOW, updatedAt: NOW },
				},
			],
			deletes: [],
		});

		await vi.waitFor(() => expect(pushed.edited).toHaveLength(1));

		const { suppressed } = pushed.edited[0] as {
			suppressed?: (recipients: string[]) => Promise<ReadonlySet<string>>;
		};

		expect(await suppressed?.([LISTENER, ELSEWHERE])).toEqual(new Set([LISTENER, ELSEWHERE]));
	});

	it("pushes a text channel message to everyone it notifies, wherever they are connected", async () => {
		await emitMentionBoth(SPACE);

		await vi.waitFor(() =>
			expect([...pushed.notified].sort()).toEqual([ELSEWHERE, LISTENER].sort()),
		);
	});

	it("notifies an account active on another device without pushing to it", async () => {
		await database.db.insert(database.tables.presenceConnections).values({
			id: "listener-desktop",
			did: LISTENER,
			activeUntil: new Date(Date.now() + 60_000).toISOString(),
			seenAt: new Date().toISOString(),
		});

		await emitMentionBoth(SPACE);

		await vi.waitFor(() =>
			expect(
				framesOfType("notificationEvent")
					.map((entry) => entry.space)
					.sort(),
			).toEqual([ELSEWHERE, LISTENER].sort()),
		);

		await vi.waitFor(() => expect(pushed.notified).toEqual([ELSEWHERE]));
	});
});

describe("connectPipeline placement records", () => {
	const reconnect = (hosted: boolean) => {
		const writes: {
			community: string;
			space: string;
			collection: string;
			rkey?: string;
			mirror?: boolean;
		}[] = [];

		const checked: string[] = [];

		disconnect();

		disconnect = connectPipeline({
			ctx: {
				...ctx,
				credentials: {
					has: async (community: string) => {
						checked.push(community);

						return hosted;
					},
				},
				writer: {
					put: async (
						community: string,
						write: { space: string; collection: string; rkey?: string },
						options: { mirror?: boolean },
					) => {
						writes.push({ community, ...write, ...options });

						return { uri: "", rkey: write.rkey ?? "" };
					},
				},
			} as unknown as AppContext,
		});

		return { writes, checked };
	};

	it("records the placement of a new message in a Space it hosts", async () => {
		const { writes } = reconnect(true);
		const rkey = nextTid();

		await putMessageRow(rkey);

		emit(messageChange(rkey));

		await vi.waitFor(() =>
			expect(writes).toEqual([
				expect.objectContaining({
					community: COMMUNITY,
					space: SPACE,
					collection: COLLECTIONS.messagePlacement,
					rkey,
					record: {
						$type: COLLECTIONS.messagePlacement,
						subject: { did: AUTHOR, rkey },
					},
					mirror: false,
				}),
			]),
		);
	});

	it("writes no placement record for a Space hosted elsewhere", async () => {
		const { writes, checked } = reconnect(false);
		const rkey = nextTid();

		await putMessageRow(rkey);

		emit(messageChange(rkey));
		await vi.waitFor(() => expect(checked).toEqual([COMMUNITY]));
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(writes).toEqual([]);
	});
});
