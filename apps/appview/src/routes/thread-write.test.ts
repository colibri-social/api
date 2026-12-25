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
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Announcer, messageEvent, silentAnnouncer, type ThreadRecipe } from "../announce.js";
import type { AppContext } from "../context.js";
import { ActorViews } from "../views/actor.js";
import { ChannelViews } from "../views/channel.js";
import { ThreadViews } from "../views/thread.js";
import type { ServerFrame } from "../ws/events.js";
import { moveMessages } from "./thread-move.js";
import { requireAnchorIn } from "./thread-shared.js";
import { repointThread } from "./thread-write.js";

const COMMUNITY = "did:plc:2hnjxkqm6bpuvvpjbztkxxxx";
const MOVER = "did:plc:7fkdlwjqmzcuvvpjbztkmmmm";
const AUTHOR = "did:plc:7fkdlwjqmzcuvvpjbztkaaaa";
const NOW = "2026-08-23T00:00:00.000Z";
const SOURCE = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannelsrc00");
const DESTINATION = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchanneldst00");
const THIRD = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannelthr00");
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

const putMessage = async (rkey: string, space = SOURCE) => {
	await database.db.insert(database.tables.messages).values({
		space,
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

const putMoved = async (rkey: string, destination: string) => {
	await database.db.insert(database.tables.labels).values({
		space: SOURCE,
		src: COMMUNITY,
		rkey: nextTid(),
		subjectDid: AUTHOR,
		subjectCollection: COLLECTIONS.message,
		subjectRkey: rkey,
		val: LABEL_VALUES.moved,
		negated: false,
		destination,
		batch: nextTid(),
		createdAt: NOW,
	});
};

const storingWriter = (): CommunityWriter => {
	return {
		put: async (community: string, write: RecordWrite) => {
			const rkey = write.rkey ?? nextTid();

			const record = write.record as {
				val: string;
				neg?: boolean;
				destination?: string;
				batch?: string;
				subject: { did: string; collection: string; rkey: string };
			};

			await database.db.insert(database.tables.labels).values({
				space: write.space,
				src: community,
				rkey,
				subjectDid: record.subject.did,
				subjectCollection: record.subject.collection,
				subjectRkey: record.subject.rkey,
				val: record.val,
				negated: record.neg ?? false,
				destination: record.destination ?? null,
				batch: record.batch ?? null,
				createdAt: NOW,
			});

			return { uri: `at://${community}/${write.collection}/${rkey}`, rkey };
		},
	} as unknown as CommunityWriter;
};

const move = (rkeys: string[], destination = DESTINATION, source = SOURCE, writer = ctx.writer) => {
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
			source,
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
	await putChannel(THIRD, "3lkchannelthr00");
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

describe("moving messages that were moved before", () => {
	const labelWrites = () => {
		return writes.filter((write) => write.collection === COLLECTIONS.label);
	};

	const messageFrames = () => {
		return published
			.filter(({ frame }) => frame.$type.endsWith("#messageEvent"))
			.map(({ space, frame }) => [space, (frame as { event?: string }).event]);
	};

	it("moves on from the place that shows the message", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putMoved(rkey, DESTINATION);

		const result = await move([rkey], THIRD, DESTINATION);

		expect(result.count).toBe(1);

		expect(labelWrites()).toEqual([
			expect.objectContaining({
				space: SOURCE,
				record: expect.objectContaining({ val: LABEL_VALUES.moved, destination: THIRD }),
			}),
		]);

		expect(messageFrames()).toEqual([
			[DESTINATION, "delete"],
			[THIRD, "create"],
		]);
	});

	it("undoes the move when the message goes back home", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putMoved(rkey, DESTINATION);
		await move([rkey], SOURCE, DESTINATION);

		expect(labelWrites()).toEqual([
			expect.objectContaining({
				space: SOURCE,
				record: expect.objectContaining({ val: LABEL_VALUES.moved, neg: true }),
			}),
		]);

		expect(messageFrames()).toEqual([
			[DESTINATION, "delete"],
			[SOURCE, "create"],
		]);
	});

	it("still undoes a move addressed to the home alone", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putMoved(rkey, DESTINATION);
		await move([rkey], SOURCE, SOURCE);

		expect(messageFrames()).toEqual([
			[DESTINATION, "delete"],
			[SOURCE, "create"],
		]);
	});

	it("moves native and moved-in messages together", async () => {
		const arrived = nextTid();
		const native = nextTid();

		await putMessage(arrived);
		await putMoved(arrived, DESTINATION);
		await putMessage(native, DESTINATION);

		const result = await move([arrived, native], THIRD, DESTINATION);

		expect(result.count).toBe(2);
		expect(labelWrites().map((write) => write.space)).toEqual([SOURCE, DESTINATION]);
	});

	it("shows the message in one place only after every move", async () => {
		const rkey = nextTid();
		const newer = nextTid();
		const channels = new ChannelViews(ctx, new ActorViews(ctx));
		const writer = storingWriter();

		const shownIn = async (space: string) => {
			const page = await channels.messages(space, null, { limit: 10 });

			return page.messages.map((message) => message.rkey);
		};

		await putMessage(rkey);
		await putMessage(newer);

		await move([rkey], DESTINATION, SOURCE, writer);
		await move([rkey], THIRD, DESTINATION, writer);

		expect(await shownIn(SOURCE)).toEqual([newer]);
		expect(await shownIn(DESTINATION)).toEqual([]);
		expect(await shownIn(THIRD)).toEqual([rkey]);

		await move([rkey], DESTINATION, THIRD, writer);

		expect(await shownIn(DESTINATION)).toEqual([rkey]);
		expect(await shownIn(THIRD)).toEqual([]);

		await move([rkey], SOURCE, DESTINATION, writer);

		expect(await shownIn(SOURCE)).toEqual([newer, rkey]);
		expect(await shownIn(DESTINATION)).toEqual([]);

		await move([rkey], THIRD, SOURCE, writer);

		expect(await shownIn(SOURCE)).toEqual([newer]);
		expect(await shownIn(THIRD)).toEqual([rkey]);
	});

	it("rejects a message that already left the source", async () => {
		const gone = nextTid();
		const native = nextTid();

		await putMessage(gone);
		await putMoved(gone, DESTINATION);
		await putMessage(native);

		await expect(move([native, gone], THIRD)).rejects.toMatchObject({
			customErrorName: "MessageNotFound",
		});

		expect(writes).toEqual([]);
		expect(published).toEqual([]);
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

	const putThread = async (anchorRkey: string, channel = SOURCE) => {
		await database.db.insert(database.tables.threads).values({
			space: THREAD,
			community: COMMUNITY,
			channel,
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

				if (write.collection === COLLECTIONS.thread) {
					await database.db
						.update(database.tables.threads)
						.set({ channel: String(write.record.channel) });
				}

				const rkey = write.rkey ?? nextTid();

				return { uri: `at://${COMMUNITY}/${write.collection}/${rkey}`, rkey };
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

	it("keeps the thread with its message on a second move", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putMoved(rkey, THIRD);
		await putThread(rkey, THIRD);
		await move([rkey], DESTINATION, THIRD);

		expectCompleteMove();
	});
});

describe("threads on moved messages", () => {
	const SECOND_THREAD = threadSpace(COMMUNITY, "3lkthreadsecond");

	const putThread = async (
		overrides: Partial<typeof database.tables.threads.$inferInsert> = {},
	) => {
		await database.db.insert(database.tables.threads).values({
			space: THREAD,
			community: COMMUNITY,
			channel: SOURCE,
			skey: "3lkthreaddst000",
			name: "side conversation",
			createdBy: AUTHOR,
			createdAt: NOW,
			visibleToRoles: [],
			visibleToMembers: [],
			lastActivityAt: NOW,
			indexedAt: NOW,
			...overrides,
		});
	};

	const anchoredTo = (rkey: string) => {
		return { anchorSpace: SOURCE, anchorAuthor: AUTHOR, anchorRkey: rkey };
	};

	const channelOf = async (space = THREAD) => {
		return (await ctx.loader.threadRow(space))?.channel;
	};

	const latestLabel = () => {
		return writes.filter((write) => write.collection === COLLECTIONS.label).at(-1);
	};

	const goneFrom = (rkey: string) => {
		return published
			.filter(({ frame }) => {
				const event = frame as { event?: string; subject?: { rkey: string } };

				return (
					frame.$type.endsWith("#messageEvent") &&
					event.event === "delete" &&
					event.subject?.rkey === rkey
				);
			})
			.map(({ space }) => space);
	};

	const shownIn = async (space: string) => {
		const channels = new ChannelViews(ctx, new ActorViews(ctx));
		const page = await channels.messages(space, null, { limit: 10 });

		return page.messages.map((message) => message.rkey);
	};

	const storeWrite = async (write: RecordWrite, rkey: string) => {
		const record = write.record as Record<string, unknown>;

		if (write.collection === COLLECTIONS.thread) {
			await database.db
				.update(database.tables.threads)
				.set({ channel: String(record.channel) })
				.where(eq(database.tables.threads.space, write.space));

			return;
		}

		const subject = record.subject as { did: string; rkey: string };

		await database.db.insert(database.tables.labels).values({
			space: write.space,
			src: COMMUNITY,
			rkey,
			subjectDid: subject.did,
			subjectCollection: COLLECTIONS.message,
			subjectRkey: subject.rkey,
			val: String(record.val),
			negated: record.neg === true,
			destination: (record.destination as string | undefined) ?? null,
			batch: (record.batch as string | undefined) ?? null,
			createdAt: NOW,
		});
	};

	beforeEach(async () => {
		ctx.writer = {
			put: async (_community: string, write: RecordWrite) => {
				const rkey = write.rkey ?? nextTid();

				writes.push(write);
				await storeWrite(write, rkey);

				return { uri: `at://${COMMUNITY}/${write.collection}/${rkey}`, rkey };
			},
		} as unknown as CommunityWriter;
	});

	it("moves on from the channel it is shown in and takes its thread along", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putThread(anchoredTo(rkey));
		await move([rkey]);
		expect(await channelOf()).toBe(DESTINATION);

		await move([rkey], THIRD, DESTINATION);

		expect(latestLabel()).toMatchObject({ space: SOURCE, record: { destination: THIRD } });
		expect(goneFrom(rkey)).toEqual([DESTINATION]);
		expect(await channelOf()).toBe(THIRD);
		expect(await shownIn(DESTINATION)).toEqual([]);
		expect(await shownIn(THIRD)).toEqual([rkey]);
	});

	it("moves back home and takes its thread along", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putThread(anchoredTo(rkey));
		await move([rkey]);
		await move([rkey], SOURCE, DESTINATION);

		expect(latestLabel()).toMatchObject({ space: SOURCE, record: { neg: true } });
		expect(goneFrom(rkey)).toEqual([DESTINATION]);
		expect(await channelOf()).toBe(SOURCE);
		expect(await shownIn(SOURCE)).toEqual([rkey]);
	});

	it("leaves a thread that was moved on its own where it is", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putThread({ ...anchoredTo(rkey), channel: THIRD });
		await move([rkey]);

		expect(await channelOf()).toBe(THIRD);
	});

	it("takes every thread that sits with the message along", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putThread(anchoredTo(rkey));
		await putThread({ ...anchoredTo(rkey), space: SECOND_THREAD, skey: "3lkthreadsecond" });
		await move([rkey]);

		expect(await channelOf()).toBe(DESTINATION);
		expect(await channelOf(SECOND_THREAD)).toBe(DESTINATION);
	});

	it("puts the thread in the parent channel when the message moves into another thread", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putThread(anchoredTo(rkey));
		await putThread({ space: SECOND_THREAD, skey: "3lkthreadsecond", channel: DESTINATION });
		await move([rkey], SECOND_THREAD);

		expect(await channelOf()).toBe(DESTINATION);
	});

	it("moves a thread that has no message", async () => {
		await database.db.update(database.tables.roles).set({ permissions: ["thread.manage"] });
		await putThread();

		const threads = new ThreadViews(ctx, new ChannelViews(ctx, new ActorViews(ctx)));

		const { thread } = await repointThread({ ctx, threads }, MOVER, {
			thread: THREAD,
			channel: DESTINATION,
		} as Parameters<typeof repointThread>[2]);

		expect(thread.channel).toBe(DESTINATION);
		expect(thread.anchor).toBeUndefined();
	});

	it("accepts a thread anchor only in the channel that shows the message", async () => {
		const rkey = nextTid();
		const anchor = { space: SOURCE, did: AUTHOR, rkey };

		await putMessage(rkey);
		await expect(requireAnchorIn(ctx, SOURCE, anchor)).resolves.toBeUndefined();

		await expect(requireAnchorIn(ctx, DESTINATION, anchor)).rejects.toMatchObject({
			customErrorName: "InvalidRequest",
		});

		await move([rkey]);
		await expect(requireAnchorIn(ctx, DESTINATION, anchor)).resolves.toBeUndefined();

		await expect(requireAnchorIn(ctx, SOURCE, anchor)).rejects.toMatchObject({
			customErrorName: "InvalidRequest",
		});
	});

	it("refuses a thread anchor that is missing or from another community", async () => {
		const rkey = nextTid();

		const foreign = channelSpace(
			"did:plc:7fkdlwjqmzcuvvpjbztkffff",
			SPACE_TYPES.channelText,
			"3lkchannelsrc00",
		);

		await expect(
			requireAnchorIn(ctx, SOURCE, { space: SOURCE, did: AUTHOR, rkey }),
		).rejects.toMatchObject({ customErrorName: "MessageNotFound" });

		await expect(
			requireAnchorIn(ctx, SOURCE, { space: foreign, did: AUTHOR, rkey }),
		).rejects.toMatchObject({ customErrorName: "InvalidRequest" });
	});
});
