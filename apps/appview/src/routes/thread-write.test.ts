import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import {
	CommunityLoader,
	type CommunityWriter,
	Membership,
	Moderation,
	type RecordWrite,
} from "@colibri-social/community";
import {
	COLLECTIONS,
	channelSpace,
	communitySpaces,
	LABEL_VALUES,
	SPACE_TYPES,
	threadSpace,
} from "@colibri-social/lexicons";
import { nextTid } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Announcer, messageEvent, silentAnnouncer, type ThreadRecipe } from "../announce.js";
import type { AppContext } from "../context.js";
import { ActorViews } from "../views/actor.js";
import { ChannelViews } from "../views/channel.js";
import { ThreadViews } from "../views/thread.js";
import type { ServerFrame } from "../ws/events.js";
import { moveMessages, repointThread } from "./thread-write.js";

const COMMUNITY = "did:plc:2hnjxkqm6bpuvvpjbztkxxxx";
const MOVER = "did:plc:7fkdlwjqmzcuvvpjbztkmmmm";
const AUTHOR = "did:plc:7fkdlwjqmzcuvvpjbztkaaaa";
const NOW = "2026-08-23T00:00:00.000Z";
const SOURCE = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannelsrc00");
const DESTINATION = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchanneldst00");
const THREAD = threadSpace(COMMUNITY, "3lkthreaddst000");

type Published = { space: string; frame: ServerFrame };
type Delivered = { did: string; frame: ServerFrame };

let database: TestDatabase;
let ctx: AppContext;
let published: Published[];
let delivered: Delivered[];
let writes: RecordWrite[];
let recipes: ThreadRecipe[];

const recordingAnnouncer = (): Announcer => {
	return {
		...silentAnnouncer,
		toChannel: (space, frame) => {
			published.push({ space, frame });
		},
		message: (space, event, message) => {
			published.push({ space, frame: messageEvent(event, space, message) });
		},
		thread: (recipe) => {
			recipes.push(recipe);
		},
		toUser: (did, frame) => {
			delivered.push({ did, frame });
		},
	};
};

const fakeWriter = (): CommunityWriter => {
	return {
		spaces: (community: string) => communitySpaces(community),
		put: async (community: string, write: RecordWrite) => {
			writes.push(write);

			const rkey = write.rkey ?? nextTid();

			return { uri: `at://${community}/${write.collection}/${rkey}`, rkey };
		},
	} as unknown as CommunityWriter;
};

const putChannel = (space: string, skey: string) => {
	return database.db.insert(database.tables.channels).values({
		space,
		community: COMMUNITY,
		spaceType: SPACE_TYPES.channelText,
		skey,
		name: skey,
	});
};

const putMessage = async (rkey: string) => {
	await database.db.insert(database.tables.messages).values({
		space: SOURCE,
		author: AUTHOR,
		rkey,
		placement: rkey,
		community: COMMUNITY,
		text: "moving along",
		createdAt: NOW,
		fromLegacyRepo: false,
		indexedAt: NOW,
	});
};

const move = (rkeys: string[], destination = DESTINATION) => {
	const writer = fakeWriter();
	const channels = new ChannelViews(ctx, new ActorViews(ctx));

	const membership = new Membership({
		db: database.db,
		tables: database.tables,
		loader: ctx.loader,
		writer,
	});

	const moderation = new Moderation({
		db: database.db,
		tables: database.tables,
		loader: ctx.loader,
		writer,
		membership,
	});

	return moveMessages(
		{ ctx, channels, threads: new ThreadViews(ctx, channels), moderation },
		MOVER,
		{
			source: SOURCE,
			destination,
			subjects: rkeys.map((rkey) => ({ did: AUTHOR, collection: COLLECTIONS.message, rkey })),
		} as Parameters<typeof moveMessages>[2],
	);
};

beforeEach(async () => {
	database = await openTestDatabase();
	published = [];
	delivered = [];
	writes = [];
	recipes = [];

	ctx = {
		announce: recordingAnnouncer(),
		database,
		config: { PUBLIC_URL: "https://appview.test" },
		loader: new CommunityLoader({ db: database.db, tables: database.tables }),
		writer: fakeWriter(),
		linkEmbeds: {
			peek: () => undefined,
			resolve: async () => new Map(),
			settle: async () => {},
		},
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
		authzChanges: { publish: () => {} },
		log: { warn: () => {}, info: () => {} },
	} as unknown as AppContext;

	const spaces = communitySpaces(COMMUNITY);

	await database.db.insert(database.tables.communities).values({
		did: COMMUNITY,
		name: "Test",
		labelers: [],
		profileSpace: spaces.profile,
		configSpace: spaces.configuration,
		membersSpace: spaces.members,
		moderationSpace: spaces.moderation,
		indexedAt: NOW,
	});

	await database.db.insert(database.tables.roles).values({
		community: COMMUNITY,
		rkey: "movers",
		name: "movers",
		color: null,
		permissions: ["thread.move"],
		position: 10,
		hoisted: false,
		mentionable: false,
		protected: false,
		channelOverrides: [],
	});

	await database.db.insert(database.tables.members).values({
		community: COMMUNITY,
		did: MOVER,
		roles: ["movers"],
		joinedAt: NOW,
		nickname: null,
	});

	await putChannel(SOURCE, "3lkchannelsrc00");
	await putChannel(DESTINATION, "3lkchanneldst00");
});

afterEach(async () => {
	await database.destroy();
});

describe("moving messages", () => {
	it("labels each message in its source and announces it in the destination", async () => {
		const first = nextTid();
		const second = nextTid();

		await putMessage(first);
		await putMessage(second);

		const result = await move([first, second]);

		expect(result.count).toBe(2);

		const labels = published.filter(({ frame }) => frame.$type.endsWith("#labelEvent"));

		expect(labels).toEqual(
			[first, second].map((rkey) => ({
				space: SOURCE,
				frame: expect.objectContaining({
					event: "create",
					space: SOURCE,
					val: LABEL_VALUES.moved,
					subject: expect.objectContaining({ did: AUTHOR, rkey }),
				}),
			})),
		);

		const arrivals = published.filter(({ frame }) => frame.$type.endsWith("#messageEvent"));

		expect(arrivals).toEqual(
			[first, second].map((rkey) => ({
				space: DESTINATION,
				frame: expect.objectContaining({
					event: "create",
					channel: DESTINATION,
					message: expect.objectContaining({ rkey }),
				}),
			})),
		);
	});

	it("writes a moved label that points at the destination", async () => {
		const rkey = nextTid();

		await putMessage(rkey);

		await move([rkey]);

		expect(writes.filter((write) => write.collection === COLLECTIONS.label)).toEqual([
			expect.objectContaining({
				space: SOURCE,
				record: expect.objectContaining({ val: LABEL_VALUES.moved, destination: DESTINATION }),
			}),
		]);
	});
});

describe("moving messages into a thread", () => {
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
			channel: SOURCE,
			skey: "3lkthreaddst000",
			name: "side conversation",
			createdBy: MOVER,
			createdAt: NOW,
			visibleToRoles: [],
			visibleToMembers: [],
			lastActivityAt: NOW,
			indexedAt: NOW,
		});
	});

	it("sends the thread to the author of the moved messages once", async () => {
		const first = nextTid();
		const second = nextTid();

		await putMessage(first);
		await putMessage(second);

		await move([first, second], THREAD);

		expect(delivered).toEqual([
			{
				did: AUTHOR,
				frame: expect.objectContaining({
					event: "update",
					thread: expect.objectContaining({ space: THREAD }),
				}),
			},
		]);
	});
});

describe("moving a bridged thread to another channel", () => {
	const BRIDGED = { connector: "discord", id: "123" };

	const putThread = async (anchorRkey: string) => {
		await database.db.insert(database.tables.threads).values({
			space: THREAD,
			community: COMMUNITY,
			channel: SOURCE,
			skey: "3lkthreaddst000",
			name: "side conversation",
			anchorSpace: SOURCE,
			anchorAuthor: AUTHOR,
			anchorRkey,
			createdBy: AUTHOR,
			createdAt: NOW,
			visibleToRoles: [],
			visibleToMembers: [],
			lastActivityAt: NOW,
			indexedAt: NOW,
		});

		await database.db.insert(database.tables.records).values({
			space: THREAD,
			author: COMMUNITY,
			collection: COLLECTIONS.thread,
			rkey: "self",
			cid: "bafythread",
			value: { bridged: BRIDGED },
			indexedAt: NOW,
		});
	};

	const threadWrite = () => {
		return writes.find((write) => write.collection === COLLECTIONS.thread);
	};

	const follow = async (did: string) => {
		await database.db
			.insert(database.tables.threadFollows)
			.values({ space: THREAD, did, createdAt: NOW });
	};

	const expectCompleteMove = () => {
		expect(threadWrite()?.record).toMatchObject({
			channel: DESTINATION,
			bridged: BRIDGED,
		});

		expect(recipes).toContainEqual(
			expect.objectContaining({
				space: THREAD,
				event: "update",
				whenHidden: "gone",
			}),
		);
	};

	beforeEach(async () => {
		await database.db
			.update(database.tables.roles)
			.set({ permissions: ["thread.move", "thread.manage"] });

		ctx.writer = {
			put: async (_community: string, write: RecordWrite) => {
				writes.push(write);

				if (write.collection !== COLLECTIONS.thread) return;

				await database.db
					.update(database.tables.threads)
					.set({ channel: String(write.record.channel) });
			},
		} as unknown as CommunityWriter;
	});

	it("keeps the bridge data and the followers when the thread is moved", async () => {
		await putThread(nextTid());
		await follow(MOVER);

		const channels = new ChannelViews(ctx, new ActorViews(ctx));
		const threads = new ThreadViews(ctx, channels);

		const { thread } = await repointThread({ ctx, threads }, MOVER, {
			thread: THREAD,
			channel: DESTINATION,
		} as Parameters<typeof repointThread>[2]);

		expect(thread.channel).toBe(DESTINATION);
		expect(thread.viewer.following).toBe(true);

		const row = await threads.row(THREAD);

		expect(row && (await threads.members(row))).toEqual([MOVER]);
		expectCompleteMove();
	});

	it("keeps the bridge data when the thread follows its moved message", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putThread(rkey);
		await move([rkey]);

		expectCompleteMove();
	});
});
