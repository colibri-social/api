import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { COLLECTIONS, channelSpace, LABEL_VALUES, threadSpace } from "@colibri-social/lexicons";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NotificationDeps } from "./deps.js";
import { nextId } from "./id.js";
import {
	badgeCount,
	hydrateNotifications,
	listNotifications,
	markSeen,
	markSeenForMessage,
	type ProfileView,
	unreadCount,
	unseenForChannel,
	unseenForChannelPage,
} from "./read.js";

const COMMUNITY = "did:plc:community0000000000000000";
const CHANNEL = channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkchannel1");
const OTHER_CHANNEL = channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkchannel2");
const THREAD = threadSpace(COMMUNITY, "3lkthread1");
const AUTHOR = "did:plc:author00000000000000000000";
const RECIPIENT = "did:plc:recipient000000000000000";

let database: TestDatabase;
let deps: NotificationDeps;
let readable: Set<string> | null;

const insertMessage = async (rkey: string, text = "hello world", author = AUTHOR) => {
	await database.db
		.insert(database.tables.messages)
		.values({
			space: CHANNEL,
			author,
			rkey,
			placement: rkey,
			community: COMMUNITY,
			text,
			facets: null,
			createdAt: "2026-08-23T00:00:00.000Z",
			indexedAt: "2026-08-23T00:00:00.000Z",
		})
		.onConflictDoNothing();
};

const insertLabel = async (subjectRkey: string, val: string, negated = false) => {
	await database.db.insert(database.tables.labels).values({
		space: CHANNEL,
		src: COMMUNITY,
		rkey: nextId(),
		subjectDid: AUTHOR,
		subjectCollection: COLLECTIONS.message,
		subjectRkey,
		val,
		negated,
		createdAt: "2026-08-23T00:00:00.000Z",
	});
};

const insertNotification = async (
	overrides: Partial<{
		id: string;
		kind: "mention" | "reply" | "message";
		indexedAt: string;
		seenAt: string | null;
		messageRkey: string;
	}> = {},
) => {
	const id = overrides.id ?? nextId();
	const messageRkey = overrides.messageRkey ?? id;

	await insertMessage(messageRkey);

	await database.db.insert(database.tables.notifications).values({
		id,
		recipient: RECIPIENT,
		kind: overrides.kind ?? "mention",
		community: COMMUNITY,
		space: CHANNEL,
		author: AUTHOR,
		messageAuthor: AUTHOR,
		messageRkey,
		mentionRole: null,
		indexedAt: overrides.indexedAt ?? "2026-08-23T00:00:00.000Z",
		seenAt: overrides.seenAt ?? null,
	});

	return id;
};

beforeEach(async () => {
	database = await openTestDatabase();
	readable = null;

	deps = {
		db: database.db,
		tables: database.tables,
		now: () => "2026-08-23T00:00:00.000Z",
		mayRead: async (space) => readable === null || readable.has(space),
	};
});

afterEach(async () => {
	await database.destroy();
});

describe("unreadCount", () => {
	it("counts unseen mentions and replies but not plain messages", async () => {
		await insertNotification({ kind: "mention" });
		await insertNotification({ kind: "reply" });
		await insertNotification({ kind: "message" });

		expect(await unreadCount(deps, RECIPIENT)).toBe(2);
	});

	it("ignores notifications already marked seen", async () => {
		await insertNotification({ kind: "mention", seenAt: "2026-08-23T00:00:01.000Z" });
		expect(await unreadCount(deps, RECIPIENT)).toBe(0);
	});

	it("ignores a notification in a space the recipient may no longer read", async () => {
		await insertNotification({ kind: "mention" });
		readable = new Set();
		expect(await unreadCount(deps, RECIPIENT)).toBe(0);
	});
});

describe("markSeen", () => {
	it("marks everything at or before the cutoff seen and returns the remaining unread count", async () => {
		await insertNotification({ kind: "mention", indexedAt: "2026-08-23T00:00:00.000Z" });
		await insertNotification({ kind: "reply", indexedAt: "2026-08-23T00:00:05.000Z" });

		const remaining = await markSeen(deps, RECIPIENT, "2026-08-23T00:00:02.000Z");

		expect(remaining).toBe(1);

		const rows = await database.db.select().from(database.tables.notifications);
		const earlier = rows.find((row) => row.indexedAt === "2026-08-23T00:00:00.000Z");
		const later = rows.find((row) => row.indexedAt === "2026-08-23T00:00:05.000Z");

		expect(earlier?.seenAt).toBe("2026-08-23T00:00:02.000Z");
		expect(later?.seenAt).toBeNull();
	});
});

describe("markSeenForMessage", () => {
	it("marks every notification for one message seen and returns the remaining unread count", async () => {
		await insertNotification({ kind: "mention", messageRkey: "3lkmsg1" });
		await insertNotification({ kind: "reply", messageRkey: "3lkmsg2" });

		const marked = await markSeenForMessage(
			deps,
			RECIPIENT,
			AUTHOR,
			"3lkmsg1",
			"2026-08-23T00:01:00.000Z",
		);

		expect(marked.unread).toBe(1);
		expect(marked.rows.map((row) => row.messageRkey)).toEqual(["3lkmsg1"]);
	});

	it("returns no rows when the message was already seen", async () => {
		await insertNotification({ kind: "mention", messageRkey: "3lkmsg1" });
		await markSeenForMessage(deps, RECIPIENT, AUTHOR, "3lkmsg1", "2026-08-23T00:01:00.000Z");

		const again = await markSeenForMessage(
			deps,
			RECIPIENT,
			AUTHOR,
			"3lkmsg1",
			"2026-08-23T00:02:00.000Z",
		);

		expect(again.rows).toEqual([]);
	});
});

describe("unseenForChannel", () => {
	it("lists unseen notifications scoped to one channel", async () => {
		await insertNotification({ kind: "message" });

		const rows = await unseenForChannel(deps, RECIPIENT, CHANNEL);

		expect(rows).toHaveLength(1);
	});
});

describe("a blocked author", () => {
	beforeEach(async () => {
		await database.db.insert(database.tables.blocks).values({
			did: RECIPIENT,
			rkey: "3lkblock1",
			subject: AUTHOR,
			createdAt: "2026-08-23T00:00:00.000Z",
		});

		await insertNotification({ kind: "mention" });
		await insertNotification({ kind: "reply" });
	});

	it("leaves the unread count, the badge and the list", async () => {
		expect(await unreadCount(deps, RECIPIENT)).toBe(0);
		expect(await badgeCount(deps, RECIPIENT)).toBe(0);
		expect((await listNotifications(deps, RECIPIENT)).notifications).toEqual([]);
	});

	it("comes back after an unblock", async () => {
		await database.db.delete(database.tables.blocks);

		expect(await unreadCount(deps, RECIPIENT)).toBe(2);
		expect(await badgeCount(deps, RECIPIENT)).toBe(2);
	});

	it("only affects the person who blocked", async () => {
		await insertMessage("3lkmsg2", "hello world", RECIPIENT);

		await database.db.insert(database.tables.notifications).values({
			id: nextId(),
			recipient: AUTHOR,
			kind: "mention",
			community: COMMUNITY,
			space: CHANNEL,
			author: RECIPIENT,
			messageAuthor: RECIPIENT,
			messageRkey: "3lkmsg2",
			mentionRole: null,
			indexedAt: "2026-08-23T00:00:00.000Z",
			seenAt: null,
		});

		expect(await unreadCount(deps, AUTHOR)).toBe(1);
	});
});

describe("a notification whose message is gone", () => {
	beforeEach(async () => {
		await insertNotification({ messageRkey: "3lkgone" });
		await insertNotification({ messageRkey: "3lkkept" });

		await database.db
			.delete(database.tables.messages)
			.where(eq(database.tables.messages.rkey, "3lkgone"));
	});

	it("leaves the unread count, the badge and the list", async () => {
		expect(await unreadCount(deps, RECIPIENT)).toBe(1);
		expect(await badgeCount(deps, RECIPIENT)).toBe(1);

		const { notifications } = await listNotifications(deps, RECIPIENT);

		expect(notifications.map((row) => row.messageRkey)).toEqual(["3lkkept"]);
	});

	it("stays when another AppView delivered it", async () => {
		await database.db
			.update(database.tables.notifications)
			.set({ originAppview: "did:web:market.example" })
			.where(eq(database.tables.notifications.messageRkey, "3lkgone"));

		expect(await unreadCount(deps, RECIPIENT)).toBe(2);
	});
});

describe("listNotifications", () => {
	it("leaves out plain message notifications", async () => {
		const mention = await insertNotification({ kind: "mention" });
		const reply = await insertNotification({ kind: "reply" });

		await insertNotification({ kind: "message" });

		const page = await listNotifications(deps, RECIPIENT);

		expect(page.notifications.map((row) => row.id).sort()).toEqual([mention, reply].sort());
	});

	it("paginates newest first with a cursor", async () => {
		const ids: string[] = [];

		for (let i = 0; i < 5; i++) {
			ids.push(await insertNotification());
		}

		const first = await listNotifications(deps, RECIPIENT, { limit: 2 });

		expect(first.notifications).toHaveLength(2);
		expect(first.cursor).toBeDefined();

		const second = await listNotifications(deps, RECIPIENT, { limit: 2, cursor: first.cursor });

		expect(second.notifications).toHaveLength(2);

		expect(second.notifications.map((row) => row.id)).not.toEqual(
			first.notifications.map((row) => row.id),
		);
	});
});

describe("hidden messages", () => {
	it("drops a notification whose message an honoured labeler hid", async () => {
		await insertMessage("3lkmsg1");
		await insertNotification({ kind: "mention", messageRkey: "3lkmsg1" });

		expect(await unreadCount(deps, RECIPIENT)).toBe(1);
		expect(await unseenForChannel(deps, RECIPIENT, CHANNEL)).toHaveLength(1);
		expect((await listNotifications(deps, RECIPIENT)).notifications).toHaveLength(1);

		await insertLabel("3lkmsg1", "hidden");

		expect(await unreadCount(deps, RECIPIENT)).toBe(0);
		expect(await unseenForChannel(deps, RECIPIENT, CHANNEL)).toHaveLength(0);
		expect((await listNotifications(deps, RECIPIENT)).notifications).toHaveLength(0);

		const rows = await database.db.select().from(database.tables.notifications);

		expect(await hydrateNotifications(deps, rows, { hydrate: async () => new Map() })).toHaveLength(
			0,
		);
	});

	it("hands the page's labels to hydration so they load once", async () => {
		await insertMessage("3lkmsg1");
		await insertNotification({ kind: "mention", messageRkey: "3lkmsg1" });
		await insertLabel("3lkmsg1", "flagged");

		const page = await listNotifications(deps, RECIPIENT);
		const labelled = [...page.labels.values()].flatMap((bySubject) => [...bySubject.values()]);

		expect(labelled.flat().map((label) => label.val)).toEqual(["flagged"]);

		const [view] = await hydrateNotifications(
			deps,
			page.notifications,
			{ hydrate: async () => new Map() },
			page.labels,
		);

		expect(view?.message?.labels?.map((label) => label.val)).toEqual(["flagged"]);
	});

	it("keeps a notification when only another message by the same author is hidden", async () => {
		await insertMessage("3lkmsg1");
		await insertMessage("3lkmsg2");
		await insertNotification({ kind: "mention", messageRkey: "3lkmsg1" });
		await insertLabel("3lkmsg2", "hidden");

		expect(await unreadCount(deps, RECIPIENT)).toBe(1);
		expect((await listNotifications(deps, RECIPIENT)).notifications).toHaveLength(1);
	});

	it("brings the notification back when the hidden label is retracted", async () => {
		await insertMessage("3lkmsg1");
		await insertNotification({ kind: "mention", messageRkey: "3lkmsg1" });
		await insertLabel("3lkmsg1", "hidden");
		expect(await unreadCount(deps, RECIPIENT)).toBe(0);

		await insertLabel("3lkmsg1", "hidden", true);
		expect(await unreadCount(deps, RECIPIENT)).toBe(1);
	});

	it("keeps a spoilered message and carries its labels on the view", async () => {
		await insertMessage("3lkmsg1");
		await insertNotification({ kind: "mention", messageRkey: "3lkmsg1" });
		await insertLabel("3lkmsg1", "spoiler");

		const rows = await database.db.select().from(database.tables.notifications);
		const [view] = await hydrateNotifications(deps, rows, { hydrate: async () => new Map() });

		expect(view?.message?.text).toBe("hello world");

		expect(view?.message?.labels).toEqual([
			expect.objectContaining({ src: COMMUNITY, val: "spoiler" }),
		]);
	});
});

describe("moved messages", () => {
	const move = async (subjectRkey: string, destination: string, negated = false) => {
		await database.db.insert(database.tables.labels).values({
			space: CHANNEL,
			src: COMMUNITY,
			rkey: nextId(),
			subjectDid: AUTHOR,
			subjectCollection: COLLECTIONS.message,
			subjectRkey,
			val: LABEL_VALUES.moved,
			negated,
			destination,
			batch: "3lkbatch0001",
			createdAt: "2026-08-23T00:00:00.000Z",
		});
	};

	const hydrateOne = async () => {
		const rows = await database.db.select().from(database.tables.notifications);
		const [view] = await hydrateNotifications(deps, rows, { hydrate: async () => new Map() });

		return view;
	};

	beforeEach(async () => {
		await insertMessage("3lkmsg1");
		await insertNotification({ kind: "mention", messageRkey: "3lkmsg1" });
	});

	it("points a ping at the channel its message moved to", async () => {
		await move("3lkmsg1", OTHER_CHANNEL);

		const view = await hydrateOne();

		expect(view?.channel).toBe(OTHER_CHANNEL);
		expect(view?.thread).toBeUndefined();
		expect(view?.message?.text).toBe("hello world");
	});

	it("points a ping at the thread its message moved to", async () => {
		await database.db.insert(database.tables.threads).values({
			space: THREAD,
			community: COMMUNITY,
			channel: CHANNEL,
			skey: "3lkthread1",
			name: "Launch plans",
			createdBy: AUTHOR,
			createdAt: "2026-08-23T00:00:00.000Z",
			visibleToRoles: [],
			visibleToMembers: [],
			lastActivityAt: "2026-08-23T00:00:00.000Z",
			indexedAt: "2026-08-23T00:00:00.000Z",
		});

		await move("3lkmsg1", THREAD);

		const view = await hydrateOne();

		expect(view?.channel).toBe(CHANNEL);
		expect(view?.thread).toBe(THREAD);
		expect(view?.threadName).toBe("Launch plans");
	});

	it("keeps a ping in its channel once the move is undone", async () => {
		await move("3lkmsg1", OTHER_CHANNEL);
		await move("3lkmsg1", OTHER_CHANNEL, true);

		expect((await hydrateOne())?.channel).toBe(CHANNEL);
	});

	it("keeps a ping in its channel when another message moved", async () => {
		await move("3lkmsg2", OTHER_CHANNEL);

		expect((await hydrateOne())?.channel).toBe(CHANNEL);
	});
});

describe("hydrateNotifications", () => {
	it("hydrates a notification into a notificationView with its message and author", async () => {
		await database.db.insert(database.tables.messages).values({
			space: CHANNEL,
			author: AUTHOR,
			rkey: "3lkmsg1",
			placement: "3lkmsg1",
			community: COMMUNITY,
			text: "hello world",
			facets: null,
			createdAt: "2026-08-23T00:00:00.000Z",
			indexedAt: "2026-08-23T00:00:00.000Z",
		});

		await insertNotification({ kind: "mention", messageRkey: "3lkmsg1" });

		const profile: ProfileView = {
			did: AUTHOR,
			handle: "author.test",
			displayName: "Author",
			isBot: false,
			syncBluesky: false,
		};

		const rows = await database.db.select().from(database.tables.notifications);

		const [view] = await hydrateNotifications(deps, rows, {
			hydrate: async () => new Map([[AUTHOR, profile]]),
		});

		expect(view?.author).toEqual(profile);
		expect(view?.message?.text).toBe("hello world");
		expect(view?.channel).toBe(CHANNEL);
	});

	it("withholds a notification in a space the recipient may no longer read", async () => {
		await insertNotification({ kind: "mention" });
		readable = new Set();

		const rows = await database.db.select().from(database.tables.notifications);

		expect(await hydrateNotifications(deps, rows, { hydrate: async () => new Map() })).toHaveLength(
			0,
		);

		expect(await listNotifications(deps, RECIPIENT)).toMatchObject({ notifications: [] });
	});

	it("falls back to a stub profile when the actor hydrator doesn't resolve a DID", async () => {
		await insertNotification({ kind: "message" });

		const rows = await database.db.select().from(database.tables.notifications);
		const [view] = await hydrateNotifications(deps, rows, { hydrate: async () => new Map() });

		expect(view?.author.did).toBe(AUTHOR);
	});

	it("resolves a bridged author for the notification and its embedded message", async () => {
		await database.db.insert(database.tables.messages).values({
			space: CHANNEL,
			author: COMMUNITY,
			rkey: "3lkmsg1",
			placement: "3lkmsg1",
			community: COMMUNITY,
			text: "from the bridge",
			facets: null,
			createdAt: "2026-08-23T00:00:00.000Z",
			indexedAt: "2026-08-23T00:00:00.000Z",
			bridged: {
				registration: "3lkregistration",
				platform: "chat",
				remoteId: "42",
				name: "Remote Ruth",
			},
		});

		await database.db.insert(database.tables.notifications).values({
			id: nextId(),
			recipient: RECIPIENT,
			kind: "mention",
			community: COMMUNITY,
			space: CHANNEL,
			author: COMMUNITY,
			messageAuthor: COMMUNITY,
			messageRkey: "3lkmsg1",
			mentionRole: null,
			indexedAt: "2026-08-23T00:00:00.000Z",
			seenAt: null,
		});

		const community: ProfileView = {
			did: COMMUNITY,
			handle: "community.test",
			displayName: "Community",
			isBot: false,
			syncBluesky: false,
		};

		const seen: { name?: string; recipient: string }[] = [];

		const rows = await database.db.select().from(database.tables.notifications);

		const [view] = await hydrateNotifications(deps, rows, {
			hydrate: async () => new Map([[COMMUNITY, community]]),
			resolveMessageAuthor: (message, profile, recipient) => {
				seen.push({ name: message.bridged?.name, recipient });

				return { ...profile, displayName: message.bridged?.name ?? profile.displayName };
			},
		});

		expect(seen).toEqual([{ name: "Remote Ruth", recipient: RECIPIENT }]);
		expect(view?.author.displayName).toBe("Remote Ruth");
		expect(view?.message?.author.displayName).toBe("Remote Ruth");
	});

	it("keeps the notification author when it differs from the message author", async () => {
		await insertMessage("3lkmsg1");

		await database.db.insert(database.tables.notifications).values({
			id: nextId(),
			recipient: RECIPIENT,
			kind: "reply",
			community: COMMUNITY,
			space: CHANNEL,
			author: RECIPIENT,
			messageAuthor: AUTHOR,
			messageRkey: "3lkmsg1",
			mentionRole: null,
			indexedAt: "2026-08-23T00:00:00.000Z",
			seenAt: null,
		});

		let calls = 0;

		const rows = await database.db.select().from(database.tables.notifications);

		const [view] = await hydrateNotifications(deps, rows, {
			hydrate: async () => new Map(),
			resolveMessageAuthor: (_message, profile) => {
				calls += 1;

				return profile;
			},
		});

		expect(calls).toBe(0);
		expect(view?.author.did).toBe(RECIPIENT);
	});

	it("drops a delivered notification from an author the recipient blocked", async () => {
		const delivered = (id: string, author: string) => {
			return {
				id,
				recipient: RECIPIENT,
				kind: "mention" as const,
				community: COMMUNITY,
				space: CHANNEL,
				author,
				messageAuthor: author,
				messageRkey: id,
				originAppview: "did:web:market.example",
				view: {
					id,
					kind: "mention",
					author: { did: author },
					channel: CHANNEL,
				},
				indexedAt: "2026-08-23T00:00:00.000Z",
			};
		};

		await database.db
			.insert(database.tables.notifications)
			.values([delivered("3lkblocked", AUTHOR), delivered("3lkkept", COMMUNITY)]);

		await database.db.insert(database.tables.blocks).values({
			did: RECIPIENT,
			rkey: "3lkblock1",
			subject: AUTHOR,
			createdAt: "2026-08-23T00:00:00.000Z",
		});

		const rows = await database.db.select().from(database.tables.notifications);

		const views = await hydrateNotifications(deps, rows, {
			hydrate: async () => new Map(),
		});

		expect(views.map((view) => view.id)).toEqual(["3lkkept"]);
	});
});

describe("unseenForChannelPage", () => {
	it("returns the label index it already built alongside the rows", async () => {
		await insertMessage("3lkmsg1");
		await insertNotification({ kind: "mention", messageRkey: "3lkmsg1" });
		await insertLabel("3lkmsg1", "spoiler");

		const page = await unseenForChannelPage(deps, RECIPIENT, CHANNEL);

		expect(page.rows).toHaveLength(1);
		expect(page.labels.get(CHANNEL)?.size).toBe(1);
	});

	it("drops a withheld row and still reports its labels", async () => {
		await insertMessage("3lkmsg1");
		await insertNotification({ kind: "mention", messageRkey: "3lkmsg1" });
		await insertLabel("3lkmsg1", "hidden");

		const page = await unseenForChannelPage(deps, RECIPIENT, CHANNEL);

		expect(page.rows).toHaveLength(0);
		expect(page.labels.get(CHANNEL)).toBeDefined();
	});

	it("hydrates from a supplied label index without filtering again", async () => {
		await insertMessage("3lkmsg1");
		await insertNotification({ kind: "mention", messageRkey: "3lkmsg1" });
		await insertLabel("3lkmsg1", "spoiler");

		const page = await unseenForChannelPage(deps, RECIPIENT, CHANNEL);

		const views = await hydrateNotifications(
			deps,
			page.rows,
			{ hydrate: async () => new Map() },
			page.labels,
		);

		expect(views).toHaveLength(1);

		expect(views[0]?.message?.labels).toEqual([
			expect.objectContaining({ src: COMMUNITY, val: "spoiler" }),
		]);
	});

	it("carries every referenced message through the batched lookup", async () => {
		for (const rkey of ["3lkmsg1", "3lkmsg2", "3lkmsg3"]) {
			await insertMessage(rkey, `text ${rkey}`);
			await insertNotification({ kind: "mention", messageRkey: rkey });
		}

		const page = await unseenForChannelPage(deps, RECIPIENT, CHANNEL);

		const views = await hydrateNotifications(
			deps,
			page.rows,
			{ hydrate: async () => new Map() },
			page.labels,
		);

		expect(views).toHaveLength(3);

		expect(views.map((view) => view.message?.text).sort()).toEqual([
			"text 3lkmsg1",
			"text 3lkmsg2",
			"text 3lkmsg3",
		]);
	});
});
