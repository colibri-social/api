import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { COLLECTIONS } from "@colibri-social/lexicons";
import { PdsClient } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "../context.js";
import { createOptionalWrites } from "../optional-writes.js";
import { ActorViews } from "./actor.js";
import { forgetProfileMisses, recentlyMissed } from "./profile-refresh.js";

const ACTOR = "did:plc:7fkdlwjqmzcuvvpjbztkaaaa";
const PDS = "https://pds.test";
const AVATAR_CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiibsojllbf5xhqzy6a";
const STALE = "2026-01-01T00:00:00.000Z";

let database: TestDatabase;
let views: ActorViews;
let ctx: AppContext;

const json = (status: number, body: unknown) => {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
};

const respondWith = (handler: (collection: string) => Response) => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request) => {
			const url = new URL(input instanceof Request ? input.url : input.toString());

			return handler(url.searchParams.get("collection") ?? "");
		}),
	);
};

const cachedRow = async () => {
	const rows = await database.db
		.select()
		.from(database.tables.profileCache)
		.where(eq(database.tables.profileCache.did, ACTOR));

	return rows[0];
};

beforeEach(async () => {
	database = await openTestDatabase();

	ctx = {
		database,
		optionalWrites: createOptionalWrites({
			log: { info: () => {}, warn: () => {} },
		}),
		log: { warn: () => {} },
		config: { PUBLIC_URL: "https://appview.test", PROFILE_FETCH_CONCURRENCY: 4 },
		identity: {
			resolveDid: async () => ({ pds: PDS }),
			resolveVerifiedHandles: async () => new Map([[ACTOR, "alice.test"]]),
		},
	} as unknown as AppContext;

	views = new ActorViews(ctx);

	await database.db.insert(database.tables.profileCache).values({
		did: ACTOR,
		colibri: {
			displayName: "Alice",
			avatar: { $type: "blob", ref: { $link: AVATAR_CID }, mimeType: "image/png", size: 1 },
			syncBluesky: false,
		},
		bsky: null,
		fetchedAt: STALE,
	});
});

afterEach(async () => {
	forgetProfileMisses();
	vi.unstubAllGlobals();
	await database.destroy();
});

const forgetCachedRow = () => {
	return database.db
		.delete(database.tables.profileCache)
		.where(eq(database.tables.profileCache.did, ACTOR));
};

describe("ActorViews.hydrate", () => {
	it("keeps the cached profile when the PDS fetch fails", async () => {
		respondWith(() => json(429, { error: "RateLimitExceeded", message: "slow down" }));

		const profile = await views.one(ACTOR);

		expect(profile.displayName).toBe("Alice");
		expect(profile.avatar).toContain(AVATAR_CID);
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
		expect((await cachedRow())?.fetchedAt).toBe(STALE);
	});

	it("looks up handles, presence, activity and voice while the cached profiles load", async () => {
		let release: () => void = () => {};

		const held = new Promise<void>((resolve) => {
			release = resolve;
		});

		const fresh = { ...(await cachedRow()), fetchedAt: new Date().toISOString() };
		const rows = new Map([[ACTOR, fresh]]);
		const internals = views as unknown as { cachedProfiles: () => Promise<typeof rows> };

		vi.spyOn(internals, "cachedProfiles").mockImplementation(async () => {
			await held;

			return rows;
		});

		const handles = vi.spyOn(ctx.identity, "resolveVerifiedHandles");
		const select = vi.spyOn(database.db, "select");
		const pending = views.hydrate([ACTOR], { voiceIn: "did:plc:space" });

		await vi.waitFor(() => expect(select).toHaveBeenCalledTimes(3));
		expect(handles).toHaveBeenCalledTimes(1);

		release();

		const profile = (await pending).get(ACTOR);

		expect(profile?.displayName).toBe("Alice");
		expect(profile?.handle).toBe("alice.test");
	});

	it("asks a blocked PDS for nothing", async () => {
		await forgetCachedRow();
		respondWith(() => json(200, { value: { displayName: "Mallory" } }));
		ctx.blocklist = { isActorBlocked: async () => true } as never;

		expect((await views.one(ACTOR)).displayName).toBe("alice.test");
		expect(fetch).not.toHaveBeenCalled();
	});

	it("serves a stale profile at once and refreshes it in the background", async () => {
		let release: () => void = () => {};

		const held = new Promise<void>((resolve) => {
			release = resolve;
		});

		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request) => {
				await held;

				const url = new URL(input instanceof Request ? input.url : input.toString());

				return url.searchParams.get("collection") === COLLECTIONS.profile
					? json(200, { value: { displayName: "Alice Updated", syncBluesky: false } })
					: json(400, { error: "RecordNotFound", message: "not found" });
			}),
		);

		const first = await views.one(ACTOR);
		const second = await views.one(ACTOR);

		expect(first.displayName).toBe("Alice");
		expect(second.displayName).toBe("Alice");
		release();
		await vi.waitFor(async () => expect((await cachedRow())?.fetchedAt).not.toBe(STALE));
		expect(fetch).toHaveBeenCalledTimes(2);
		expect((await views.one(ACTOR)).displayName).toBe("Alice Updated");
	});

	it("skips fetching a profile again shortly after a failed fetch", async () => {
		await forgetCachedRow();
		respondWith(() => json(502, { error: "BadGateway", message: "down" }));

		await views.one(ACTOR);
		await views.one(ACTOR);

		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("reads profiles on the Colibri PDS through its local address", async () => {
		const local = vi.fn(async () => json(400, { error: "RecordNotFound", message: "not found" }));

		respondWith(() => json(500, { error: "Unexpected", message: "public route used" }));

		ctx = {
			...ctx,
			config: { ...ctx.config, PDS_URL: PDS },
			pds: new PdsClient({ service: PDS, fetch: local }),
		} as unknown as AppContext;

		views = new ActorViews(ctx);
		await forgetCachedRow();
		await views.one(ACTOR);

		expect(local).toHaveBeenCalledTimes(2);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("answers isBot from the cached profile without fetching it", async () => {
		respondWith(() => json(500, { error: "Unexpected", message: "fetched" }));

		expect(await views.isBot(ACTOR)).toBe(false);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("marks an account that labels itself as a bot", async () => {
		await forgetCachedRow();

		respondWith((collection) =>
			collection === COLLECTIONS.profile
				? json(200, {
						value: {
							displayName: "Ping Bot",
							syncBluesky: false,
							labels: {
								$type: "com.atproto.label.defs#selfLabels",
								values: [{ val: "bot" }],
							},
						},
					})
				: json(400, { error: "RecordNotFound", message: "not found" }),
		);

		expect((await views.one(ACTOR)).isBot).toBe(true);
	});

	it("leaves accounts without the bot label unmarked", async () => {
		respondWith(() => json(429, { error: "RateLimitExceeded", message: "slow down" }));

		expect((await views.one(ACTOR)).isBot).toBe(false);
		await vi.waitFor(() => expect(recentlyMissed(ACTOR)).toBe(true));
	});

	it("treats a missing record as an empty profile and caches it", async () => {
		await forgetCachedRow();

		respondWith((collection) =>
			collection === COLLECTIONS.profile
				? json(200, { value: { displayName: "Alice Updated", syncBluesky: false } })
				: json(400, { error: "RecordNotFound", message: "not found" }),
		);

		const profile = await views.one(ACTOR);

		expect(profile.displayName).toBe("Alice Updated");
		expect(profile.avatar).toBeUndefined();

		const row = await cachedRow();

		expect(row?.fetchedAt).not.toBe(STALE);
		expect(row?.bsky).toBeNull();
	});

	it.each([
		{
			name: "uses the record's pronouns",
			colibri: { pronouns: "she/her", syncBluesky: false },
			bsky: { pronouns: "they/them" },
			expected: "she/her",
		},
		{
			name: "ignores Bluesky pronouns without sync",
			colibri: { syncBluesky: false },
			bsky: { pronouns: "they/them" },
			expected: undefined,
		},
		{
			name: "falls back to Bluesky pronouns while synced",
			colibri: { syncBluesky: true },
			bsky: { pronouns: "they/them" },
			expected: "they/them",
		},
		{
			name: "prefers the record's pronouns while synced",
			colibri: { pronouns: "she/her", syncBluesky: true },
			bsky: { pronouns: "they/them" },
			expected: "she/her",
		},
		{
			name: "uses Bluesky pronouns without a Colibri record",
			colibri: null,
			bsky: { pronouns: "he/him" },
			expected: "he/him",
		},
	])("$name", async ({ colibri, bsky, expected }) => {
		await forgetCachedRow();

		respondWith((collection) => {
			const value = collection === COLLECTIONS.profile ? colibri : bsky;

			return value
				? json(200, { value })
				: json(400, { error: "RecordNotFound", message: "not found" });
		});

		const profile = await views.one(ACTOR);

		expect(profile.pronouns).toBe(expected);
	});
});

describe("ActorViews voice state", () => {
	const SPACE = "did:plc:voicespaceaaaaaaaaaaaaaaa";
	const OTHER_SPACE = "did:plc:otherspaceaaaaaaaaaaaaaaa";
	const CHANNEL = `at:space/${SPACE}/social.colibri.beta.channel.voice/3lkvoice`;

	beforeEach(async () => {
		respondWith(() => json(400, { error: "RecordNotFound", message: "not found" }));

		await database.db.insert(database.tables.userPresence).values({
			did: ACTOR,
			derivedState: "online",
			requestedState: null,
			statusText: null,
			statusEmoji: null,
			statusCustomEmoji: null,
			statusExpiresAt: null,
			statusShowWhileOffline: false,
			updatedAt: new Date().toISOString(),
		});

		await database.db.insert(database.tables.voiceParticipants).values({
			channel: CHANNEL,
			did: ACTOR,
			nodeId: "eu-1",
			updatedAt: new Date().toISOString(),
		});
	});

	it("leaves voice out without a Space to scope it to", async () => {
		const profile = await views.one(ACTOR);

		expect(profile.presence?.onlineState).toBe("online");
		expect(profile.presence?.voice).toBeUndefined();
	});

	it("leaves out a call in another Space", async () => {
		const profile = await views.one(ACTOR, { voiceIn: OTHER_SPACE });

		expect(profile.presence?.voice).toBeUndefined();
	});

	it("includes a call in the Space being viewed", async () => {
		const profile = await views.one(ACTOR, { voiceIn: SPACE });

		expect(profile.presence?.voice?.channel).toBe(CHANNEL);
	});
});

describe("resolveMessageAuthor", () => {
	const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
	const SPACE = `at://${COMMUNITY}/social.colibri.beta.channel.text/3lkchannelaaaa`;
	const VIEWER = "did:plc:viewerxxxxxxxxxxxxxxxxxxxxxx";

	const community = {
		did: COMMUNITY,
		handle: "community.test",
		displayName: "Community",
		isBot: false,
		syncBluesky: false,
	} as never;

	const bridged = {
		registration: "3lkbridgeaaaa",
		platform: "chat",
		remoteId: "ruth-1",
		name: "Remote Ruth",
		avatar: { $type: "blob", ref: { $link: AVATAR_CID }, mimeType: "image/png", size: 1 },
	};

	const resolver = () => {
		return new ActorViews({
			config: { PUBLIC_URL: "https://appview.test", SIGNING_KEY: "c".repeat(64) },
		} as unknown as AppContext);
	};

	it("swaps in the remote author with an avatar signed for the viewer", () => {
		const author = resolver().resolveMessageAuthor(
			{ author: COMMUNITY, community: COMMUNITY, bridged },
			community,
			SPACE,
			VIEWER,
		);

		expect(author?.displayName).toBe("Remote Ruth");
		expect(author?.bridge?.remoteId).toBe("ruth-1");

		const avatar = new URL(author?.avatar ?? "");

		expect(avatar.searchParams.get("did")).toBe(COMMUNITY);
		expect(avatar.searchParams.get("space")).toBe(SPACE);
		expect(avatar.searchParams.get("viewer")).toBe(VIEWER);
		expect(avatar.searchParams.get("sig")).toBeTruthy();
	});

	it("leaves the avatar unsigned when there is no viewer", () => {
		const author = resolver().resolveMessageAuthor(
			{ author: COMMUNITY, community: COMMUNITY, bridged },
			community,
			SPACE,
			null,
		);

		expect(new URL(author?.avatar ?? "").searchParams.has("sig")).toBe(false);
	});

	it("keeps the profile for a message the community did not write", () => {
		const author = resolver().resolveMessageAuthor(
			{ author: ACTOR, community: COMMUNITY, bridged },
			community,
			SPACE,
			VIEWER,
		);

		expect(author).toBe(community);
	});
});
