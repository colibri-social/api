import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { COLLECTIONS, channelSpace, SPACE_TYPES } from "@colibri-social/lexicons";
import type { ProjectionDeps } from "@colibri-social/projections";
import { emptySetHash, setHashToBase64 } from "@colibri-social/space";
import type { RepoChange, RepoCursor, SyncStore } from "@colibri-social/space-sync";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { drizzleIdentityStore, drizzleNotifyTokens, drizzleSyncStore } from "./stores.js";

const COMMUNITY = "did:plc:communityaaaaaaaaaaaaaaaaaa";
const AUTHOR = "did:plc:authoraaaaaaaaaaaaaaaaaaaaaa";
const SPACE = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannel1");
const NOW = "2026-08-23T00:00:00.000Z";

let database: TestDatabase;
let store: SyncStore;
let projections: ProjectionDeps;

const cursor = (
	appliedRev: string,
	state: RepoCursor["state"] = "active",
): Pick<RepoCursor, "space" | "author" | "appliedRev" | "setHashBase64" | "state"> => {
	return {
		space: SPACE,
		author: AUTHOR,
		appliedRev,
		setHashBase64: "aGFzaA==",
		state,
	};
};

const message = (rkey: string, text: string) => {
	return {
		collection: COLLECTIONS.message,
		rkey,
		cid: `bafy${rkey}`,
		value: { $type: COLLECTIONS.message, text, createdAt: NOW },
	};
};

const change = (puts: RepoChange["puts"], deletes: RepoChange["deletes"] = []): RepoChange => {
	return {
		space: SPACE,
		author: AUTHOR,
		puts,
		deletes,
	};
};

const storedRecords = () => {
	return database.db
		.select()
		.from(database.tables.records)
		.where(
			and(eq(database.tables.records.space, SPACE), eq(database.tables.records.author, AUTHOR)),
		);
};

const storedMessages = () => {
	return database.db
		.select()
		.from(database.tables.messages)
		.where(eq(database.tables.messages.space, SPACE));
};

const SYNC_OPTIONS = { threadIdleSeconds: 7 * 24 * 60 * 60 };
const READ_ONLY = "the requester may not post in this channel";

const gatedStore = (gate: { readOnly: boolean }) => {
	return drizzleSyncStore(
		database,
		{
			...projections,
			admit: async () => {
				return gate.readOnly ? { reason: READ_ONLY, final: true } : null;
			},
		},
		SYNC_OPTIONS,
	);
};

const refusedRkeys = async () => {
	return (await database.db.select().from(database.tables.refusedWrites)).map((row) => row.rkey);
};

const messageRkeys = async () => {
	return (await storedMessages()).map((row) => row.rkey);
};

beforeEach(async () => {
	database = await openTestDatabase();
	projections = { db: database.db, tables: database.tables, now: () => NOW };
	store = drizzleSyncStore(database, projections, SYNC_OPTIONS);

	await database.db.insert(database.tables.channels).values({
		space: SPACE,
		community: COMMUNITY,
		spaceType: SPACE_TYPES.channelText,
		skey: "3lkchannel1",
		name: "general",
		description: null,
		category: null,
		position: 0,
		ownerOnly: false,
		allowedRoles: [],
		allowedMembers: [],
		visibleToRoles: [],
		visibleToMembers: [],
		linkEmbeds: null,
		migratedFrom: null,
	});
});

afterEach(async () => {
	await database.destroy();
});

describe("commit", () => {
	it("stores records, projections and the cursor together", async () => {
		await store.commit(change([message("3mry5ybrkzc22", "hello")]), cursor("rev1"));

		expect(await storedRecords()).toHaveLength(1);
		expect((await storedMessages())[0]).toMatchObject({ rkey: "3mry5ybrkzc22", text: "hello" });

		expect(await store.loadCursor(SPACE, AUTHOR)).toMatchObject({
			appliedRev: "rev1",
			setHashBase64: "aGFzaA==",
			state: "active",
		});
	});

	it("applies deletes to both the record store and the projection", async () => {
		await store.commit(
			change([message("3mry5ybrkzc22", "hello"), message("3mry5ybrlyk22", "world")]),
			cursor("rev1"),
		);

		await store.commit(
			change([], [{ collection: COLLECTIONS.message, rkey: "3mry5ybrkzc22" }]),
			cursor("rev2"),
		);

		expect(await storedRecords()).toHaveLength(1);
		expect(await storedMessages()).toHaveLength(1);
		expect((await store.loadCursor(SPACE, AUTHOR))?.appliedRev).toBe("rev2");
	});

	it("hands the removed record's value to the change it deleted", async () => {
		await store.commit(change([message("3mry5ybrkzc22", "hello")]), cursor("rev1"));

		const deleted = change(
			[],
			[
				{ collection: COLLECTIONS.message, rkey: "3mry5ybrkzc22" },
				{ collection: COLLECTIONS.message, rkey: "3mry5ybrlyk22" },
			],
		);

		await store.commit(deleted, cursor("rev2"));

		expect(deleted.deletes[0]?.previous).toMatchObject({ text: "hello" });
		expect(deleted.deletes[1]?.previous).toBeUndefined();
	});

	it("clears a failure count when a repo recovers", async () => {
		await store.saveCursor({
			...cursor("rev1", "error"),
			consecutiveFailures: 4,
			retryAfter: new Date(NOW),
		});

		await store.commit(change([message("3mry5ybrkzc22", "hello")]), cursor("rev2"));

		expect(await store.loadCursor(SPACE, AUTHOR)).toMatchObject({
			state: "active",
			consecutiveFailures: 0,
			retryAfter: null,
		});
	});

	it("keeps a record that was deleted and created again in one change", async () => {
		await store.commit(change([message("3mry5ybrkzc22", "hello")]), cursor("rev1"));

		const again = change(
			[message("3mry5ybrkzc22", "again")],
			[{ collection: COLLECTIONS.message, rkey: "3mry5ybrkzc22" }],
		);

		await store.commit(again, cursor("rev2"));

		expect(await storedRecords()).toHaveLength(1);
		expect((await storedMessages()).map((row) => row.text)).toEqual(["again"]);
	});

	it("leaves neither records nor the cursor behind when projection fails", async () => {
		await store.commit(change([message("3mry5ybrkzc22", "hello")]), cursor("rev1"));

		const broken = drizzleSyncStore(
			database,
			{
				...projections,
				now: () => {
					throw new Error("projection exploded");
				},
			},
			SYNC_OPTIONS,
		);

		await expect(
			broken.commit(change([message("3mry5ybrlyk22", "world")]), cursor("rev2")),
		).rejects.toThrow("projection exploded");

		expect(await storedRecords()).toHaveLength(1);
		expect(await storedMessages()).toHaveLength(1);
		expect((await store.loadCursor(SPACE, AUTHOR))?.appliedRev).toBe("rev1");
	});
});

describe("replace", () => {
	it("rebuilds a repo from scratch and drops what is no longer there", async () => {
		await store.commit(
			change([message("3mry5ybrkzc22", "hello"), message("3mry5ybrlyk22", "world")]),
			cursor("rev1"),
		);

		await store.replace(
			{ space: SPACE, author: AUTHOR, puts: [message("3mry5ybrmxs22", "rebuilt")] },
			cursor("rev9"),
		);

		expect(await storedRecords()).toHaveLength(1);

		const messages = await storedMessages();

		expect(messages).toHaveLength(1);
		expect(messages[0]).toMatchObject({ rkey: "3mry5ybrmxs22", text: "rebuilt" });
		expect((await store.loadCursor(SPACE, AUTHOR))?.appliedRev).toBe("rev9");
	});
});

describe("refusals", () => {
	it("keeps admitted messages through a resync after the channel turns read-only", async () => {
		const gate = { readOnly: false };
		const gated = gatedStore(gate);

		await gated.commit(change([message("3mry5ybrkzc22", "before")]), cursor("rev1"));
		gate.readOnly = true;
		await gated.commit(change([message("3mry5ybrlyk22", "after")]), cursor("rev2"));

		await gated.replace(
			{
				space: SPACE,
				author: AUTHOR,
				puts: [message("3mry5ybrkzc22", "before"), message("3mry5ybrlyk22", "after")],
			},
			cursor("rev3"),
		);

		expect(await messageRkeys()).toEqual(["3mry5ybrkzc22"]);
		expect(await refusedRkeys()).toEqual(["3mry5ybrlyk22"]);
	});

	it("keeps a refused message out of a resync after the channel opens again", async () => {
		const gate = { readOnly: true };
		const gated = gatedStore(gate);

		await gated.commit(change([message("3mry5ybrkzc22", "locked")]), cursor("rev1"));
		gate.readOnly = false;

		await gated.replace(
			{ space: SPACE, author: AUTHOR, puts: [message("3mry5ybrkzc22", "locked")] },
			cursor("rev2"),
		);

		expect(await messageRkeys()).toEqual([]);
	});

	it("forgets a refusal once its record is deleted", async () => {
		const gated = gatedStore({ readOnly: true });

		await gated.commit(change([message("3mry5ybrkzc22", "locked")]), cursor("rev1"));

		await gated.commit(
			change([], [{ collection: COLLECTIONS.message, rkey: "3mry5ybrkzc22" }]),
			cursor("rev2"),
		);

		expect(await refusedRkeys()).toEqual([]);
	});

	it("forgets refusals for records a resync no longer finds", async () => {
		const gated = gatedStore({ readOnly: true });

		await gated.commit(
			change([message("3mry5ybrkzc22", "gone"), message("3mry5ybrlyk22", "kept")]),
			cursor("rev1"),
		);

		await gated.replace(
			{ space: SPACE, author: AUTHOR, puts: [message("3mry5ybrlyk22", "kept")] },
			cursor("rev2"),
		);

		expect(await refusedRkeys()).toEqual(["3mry5ybrlyk22"]);
	});

	it("forgets a dropped repo's refusals", async () => {
		const gated = gatedStore({ readOnly: true });

		await gated.commit(change([message("3mry5ybrkzc22", "locked")]), cursor("rev1"));
		await gated.dropRepo(SPACE, AUTHOR);

		expect(await refusedRkeys()).toEqual([]);
	});
});

describe("listCursors", () => {
	it("flags the repos with an empty set and leaves out the hashes", async () => {
		const retryAfter = new Date("2026-08-24T00:00:00.000Z");
		const empty = setHashToBase64(emptySetHash());

		const save = (author: string, overrides: Partial<RepoCursor>) => {
			return store.saveCursor({
				space: SPACE,
				author,
				appliedRev: null,
				setHashBase64: null,
				state: "active",
				consecutiveFailures: 0,
				retryAfter: null,
				...overrides,
			});
		};

		await save("did:plc:empty", { setHashBase64: empty });
		await save("did:plc:unsynced", { state: "error", retryAfter });
		await save("did:plc:written", { appliedRev: "rev1", setHashBase64: "aGFzaA==" });

		const listed = await store.listCursors(SPACE);

		expect(listed.sort((a, b) => a.author.localeCompare(b.author))).toEqual([
			{
				author: "did:plc:empty",
				appliedRev: null,
				state: "active",
				retryAfter: null,
				hasEmptySet: true,
			},
			{
				author: "did:plc:unsynced",
				appliedRev: null,
				state: "error",
				retryAfter,
				hasEmptySet: false,
			},
			{
				author: "did:plc:written",
				appliedRev: "rev1",
				state: "active",
				retryAfter: null,
				hasEmptySet: false,
			},
		]);

		expect((await store.loadCursor(SPACE, "did:plc:empty"))?.setHashBase64).toBe(empty);
	});
});

describe("dropRepo", () => {
	it("removes the repo's records, projections and cursor", async () => {
		await store.commit(change([message("3mry5ybrkzc22", "hello")]), cursor("rev1"));

		await store.dropRepo(SPACE, AUTHOR);

		expect(await storedRecords()).toHaveLength(0);
		expect(await storedMessages()).toHaveLength(0);
		expect(await store.loadCursor(SPACE, AUTHOR)).toBeNull();
	});
});

describe("dropSpace", () => {
	it("forgets every repo, the credential and the notify registration", async () => {
		await database.db.insert(database.tables.spaces).values({
			uri: SPACE,
			authority: COMMUNITY,
			spaceType: SPACE_TYPES.channelText,
			skey: "3lkchannel1",
			community: COMMUNITY,
			host: "https://pds.test",
			createdAt: NOW,
		});

		await database.db.insert(database.tables.spaceCredentials).values({
			space: SPACE,
			credential: "credential",
			keyDid: "did:key:zDnaeTest",
			privateKey: "AAAA",
			expiresAt: NOW,
		});

		await database.db.insert(database.tables.notifyRegistrations).values({
			space: SPACE,
			token: "token",
			expiresAt: NOW,
		});

		await store.commit(change([message("3mry5ybrkzc22", "hello")]), cursor("rev1"));

		await store.dropSpace(SPACE);

		expect(await storedRecords()).toHaveLength(0);
		expect(await storedMessages()).toHaveLength(0);
		expect(await store.listSpaces()).toHaveLength(0);

		expect(
			await database.db
				.select()
				.from(database.tables.spaceCredentials)
				.where(eq(database.tables.spaceCredentials.space, SPACE)),
		).toHaveLength(0);

		expect(
			await database.db
				.select()
				.from(database.tables.notifyRegistrations)
				.where(eq(database.tables.notifyRegistrations.space, SPACE)),
		).toHaveLength(0);
	});
});

describe("expectedRepos", () => {
	const MEMBER = "did:plc:memberaaaaaaaaaaaaaaaaaaaaaa";

	const declareSpace = async (uri: string, spaceType: string, community: string | null) => {
		await database.db.insert(database.tables.spaces).values({
			uri,
			authority: community ?? COMMUNITY,
			spaceType,
			skey: "3lkchannel1",
			community,
			host: "https://pds.test",
			createdAt: NOW,
		});
	};

	beforeEach(async () => {
		await database.db.insert(database.tables.members).values({
			community: COMMUNITY,
			did: MEMBER,
			roles: [],
			joinedAt: NOW,
		});
	});

	it("names the community and every member for a channel space", async () => {
		await declareSpace(SPACE, SPACE_TYPES.channelText, COMMUNITY);

		expect((await store.expectedRepos?.(SPACE))?.sort()).toEqual([COMMUNITY, MEMBER].sort());
	});

	it("names only the authority for a space members do not write to", async () => {
		const configuration = `at://${COMMUNITY}/space/${SPACE_TYPES.communityConfiguration}/self`;

		await declareSpace(configuration, SPACE_TYPES.communityConfiguration, COMMUNITY);

		expect(await store.expectedRepos?.(configuration)).toEqual([COMMUNITY]);
	});

	it("names nothing for a space it has never registered", async () => {
		expect(await store.expectedRepos?.("at://did:plc:nope/space/x.y.z/self")).toEqual([]);
	});
});

describe("notify registrations", () => {
	it("issues one token per space and keeps it across calls", async () => {
		const tokens = drizzleNotifyTokens(database);
		const OTHER = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannel2");

		const first = await tokens.tokenFor(SPACE);
		const again = await tokens.tokenFor(SPACE);
		const other = await tokens.tokenFor(OTHER);

		expect(Buffer.from(first, "base64url")).toHaveLength(32);
		expect(again).toBe(first);
		expect(other).not.toBe(first);
	});

	it("only accepts the token issued for that space", async () => {
		const tokens = drizzleNotifyTokens(database);
		const OTHER = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannel2");
		const token = await tokens.tokenFor(SPACE);
		const otherToken = await tokens.tokenFor(OTHER);

		expect(await tokens.matches(SPACE, token)).toBe(true);
		expect(await tokens.matches(SPACE, otherToken)).toBe(false);
		expect(await tokens.matches(SPACE, `${token}x`)).toBe(false);

		expect(
			await tokens.matches(channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lk"), token),
		).toBe(false);
	});

	it("checks a known token without asking the database again", async () => {
		const tokens = drizzleNotifyTokens(database);
		const token = await tokens.tokenFor(SPACE);

		expect(await tokens.matches(SPACE, token)).toBe(true);

		await database.db.delete(database.tables.notifyRegistrations);

		expect(await tokens.matches(SPACE, token)).toBe(true);
		expect(await tokens.matches(SPACE, `${token}x`)).toBe(false);

		tokens.forget(SPACE);

		expect(await tokens.matches(SPACE, token)).toBe(false);
	});

	it("accepts a replaced token and registers with it right away", async () => {
		const tokens = drizzleNotifyTokens(database);
		const old = await tokens.tokenFor(SPACE);

		expect(await tokens.matches(SPACE, old)).toBe(true);

		await database.db.update(database.tables.notifyRegistrations).set({ token: "replaced" });

		expect(await tokens.tokenFor(SPACE)).toBe("replaced");
		expect(await tokens.matches(SPACE, "replaced")).toBe(true);
		expect(await tokens.matches(SPACE, old)).toBe(false);
	});

	it("lists a registration once an authorization has renewed it", async () => {
		const tokens = drizzleNotifyTokens(database);
		const token = await tokens.tokenFor(SPACE);

		expect(await store.listRegistrations?.()).toEqual([]);

		await store.saveRegistration?.({ space: SPACE, expiresAt: new Date(NOW) });

		expect(await store.listRegistrations?.()).toEqual([{ space: SPACE, expiresAt: new Date(NOW) }]);
		expect(await tokens.tokenFor(SPACE)).toBe(token);
	});
});

describe("saved identities", () => {
	const identity = (index: number, handle: string | null) => {
		return {
			did: `did:plc:user${index}`,
			handle,
			handleVerified: handle !== null,
			pds: "https://pds.test",
			signingKey: null,
			fetchedAt: new Date(NOW),
		};
	};

	it("saves more identities than one statement holds and updates the known ones", async () => {
		const identities = drizzleIdentityStore(database);
		const many = Array.from({ length: 1_201 }, (_, index) => identity(index, `u${index}.test`));

		await identities.save([identity(700, "old.test"), identity(5_000, "kept.test")]);
		await identities.save(many);

		const loaded = await identities.load([...many.map(({ did }) => did), "did:plc:user5000"]);

		expect(loaded.size).toBe(1_202);
		expect(loaded.get("did:plc:user700")).toEqual(identity(700, "u700.test"));
		expect(loaded.get("did:plc:user5000")?.handle).toBe("kept.test");
	});

	it("clears a handle that is no longer valid", async () => {
		const identities = drizzleIdentityStore(database);

		await identities.save([identity(1, "u1.test")]);
		await identities.save([identity(1, null)]);

		expect((await identities.load(["did:plc:user1"])).get("did:plc:user1")).toEqual(
			identity(1, null),
		);
	});
});
