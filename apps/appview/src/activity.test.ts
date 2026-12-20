import {
	type ListeningSource,
	openTestDatabase,
	type TestDatabase,
} from "@colibri-social/appview-db";
import { asDatetime, type social } from "@colibri-social/lexicons";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	backfillActivity,
	clearActivities,
	clearActivityRecord,
	saveActivityRecord,
	setActivitySharing,
	sweepLapsedActivities,
} from "./activity.js";
import {
	ATRADIO_STATUS_COLLECTION,
	GAMES_STATUS_COLLECTION,
	ROCKSKY_STATUS_COLLECTION,
	TEAL_STATUS_COLLECTION,
} from "./activity-mapper.js";
import type { AppContext } from "./context.js";
import { loadActorActivities } from "./views/activity.js";
import type { ServerFrame } from "./ws/events.js";

type Presence = social.colibri.beta.actor.defs.Presence;
type Activity = social.colibri.beta.presence.activity.Main;
type Listening = social.colibri.beta.presence.activity.Listening;
type Playing = social.colibri.beta.presence.activity.Playing;
type Progress = social.colibri.beta.presence.activity.Progress;

vi.mock("@colibri-social/space", async (importOriginal) => ({
	...(await importOriginal<object>()),
	PdsClient: class {
		async getPublicRecord(_did: string, collection: string) {
			const value = published.get(collection);

			if (!value) throw new Error(`no ${collection} record`);

			return { value };
		}

		async listPublicRecords(_did: string, collection: string) {
			const value = published.get(collection);

			return {
				records: value
					? [{ uri: `at://${_did}/${collection}/com.example.game`, cid: "cid", value }]
					: [],
			};
		}
	},
}));

const ACTOR = "did:plc:listeneraaaaaaaaaaaaaaaaaa";
const ACTOR_ALT = "did:plc:listenerbbbbbbbbbbbbbbbbbb";
const COMMUNITY = "did:plc:communityaaaaaaaaaaaaaaaaaa";
const NOW = Date.parse("2026-08-25T13:20:00.000Z");
const SOON = "2026-08-25T13:20:05.000Z";
const FUTURE = "2026-08-25T15:00:00.000Z";
const PAST = "2026-08-25T13:19:55.000Z";

const record = {
	$type: "social.colibri.beta.presence.activity",
	title: "Some Game",
	summary: "",
	expiresAt: SOON,
};

const listening = {
	$type: "social.colibri.beta.presence.activity#listening",
	track: "Track Name",
	album: "Album Name",
	artists: ["Artist 1", "Artist 2"],
};

let database: TestDatabase;
let announced: Array<{ to: string; frame: ServerFrame }>;
let ctx: AppContext;
const published = new Map<string, unknown>();

beforeEach(async () => {
	database = await openTestDatabase();
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
	announced = [];
	published.clear();

	ctx = {
		announce: {
			toUser: (did: string, frame: ServerFrame) => announced.push({ to: did, frame }),
			toCommunity: (community: string, frame: ServerFrame) =>
				announced.push({ to: community, frame }),
		},
		config: { PUBLIC_URL: "https://appview.test", SIGNING_KEY: "abcdef0123456789" },
		database,
		// artwork,
		// games,
		identity: { resolveDid: async () => ({ pds: "https://pds.test" }) },
		voice: null,
		log: { warn: () => undefined, debug: () => undefined },
	} as unknown as AppContext;

	await database.db
		.insert(database.tables.members)
		.values({ did: ACTOR, community: COMMUNITY, roles: [], joinedAt: "2026-08-01T00:00:00.000Z" });

	await database.db.insert(database.tables.userPresence).values({
		did: ACTOR,
		derivedState: "online",
		updatedAt: new Date(NOW).toISOString(),
	});
});

afterEach(async () => {
	vi.useRealTimers();
	await database.destroy();
});

const sharing = async (shareActivity: boolean) => {
	await database.db
		.insert(database.tables.actorSettings)
		.values({ did: ACTOR, shareActivity })
		.onConflictDoUpdate({ target: database.tables.actorSettings.did, set: { shareActivity } });
};

const store = async (
	key: string,
	expiresAt: string,
	actor: string = ACTOR,
	activity: Partial<Activity> = {},
) => {
	await database.db.insert(database.tables.actorActivities).values({
		did: actor,
		collection: "social.colibri.beta.presence.activity",
		key,
		activity: { title: key, summary: "", expiresAt, ...activity },
		expiresAt,
	});
};

const retrieve = async (key: string, actor: string = ACTOR) => {
	return await database.db
		.select()
		.from(database.tables.actorActivities)
		.where(
			and(
				eq(database.tables.actorActivities.did, actor),
				eq(database.tables.actorActivities.key, key),
			),
		);
};

describe("clearing", () => {
	it("says nothing when there was nothing to clear", async () => {
		await clearActivities(ctx, ACTOR);
		expect(announced).toHaveLength(0);
	});

	it("drops the activity of someone who turns sharing off", async () => {
		await sharing(true);
		await store(TEAL_STATUS_COLLECTION, SOON);
		await sharing(false);
		await setActivitySharing(ctx, ACTOR, false);

		const rows = await retrieve(TEAL_STATUS_COLLECTION);

		expect(rows).toHaveLength(0);
		expect(announced).not.toHaveLength(0);
	});

	it("sweeps up an activity that lapsed while nothing was written", async () => {
		await sharing(true);
		await store(TEAL_STATUS_COLLECTION, PAST);
		await sweepLapsedActivities(ctx);

		const rows = await retrieve(TEAL_STATUS_COLLECTION);

		expect(rows).toHaveLength(0);
		expect(announced).not.toHaveLength(0);
	});

	it("sweeps only the service whose activity lapsed", async () => {
		await sharing(true);
		await store(TEAL_STATUS_COLLECTION, PAST);
		await store(ROCKSKY_STATUS_COLLECTION, SOON);
		await sweepLapsedActivities(ctx);

		const teal_rows = await retrieve(TEAL_STATUS_COLLECTION);
		const rocksky_rows = await retrieve(ROCKSKY_STATUS_COLLECTION);

		expect(teal_rows).toHaveLength(0);
		expect(rocksky_rows).toHaveLength(1);
		expect(announced).not.toHaveLength(0);
	});

	it("only touches people with lapsed activities", async () => {
		await sharing(true);
		await store(TEAL_STATUS_COLLECTION, PAST);
		await store(ROCKSKY_STATUS_COLLECTION, SOON, ACTOR_ALT);
		expect(await sweepLapsedActivities(ctx)).toBe(1);
	});
});

describe("saveActivityRecord", () => {
	it("ignores with a invalid expiry date", async () => {
		const KEY = "com.example.game";

		await sharing(true);

		await saveActivityRecord(ctx, ACTOR, "social.colibri.beta.presence.activity", KEY, {
			...record,
			expiresAt: FUTURE,
		});

		const rows = await retrieve(KEY);

		expect(rows).toHaveLength(0);
		expect(announced).toHaveLength(0);
	});

	it("ignores a status from someone who does not share their listening", async () => {
		const KEY = "com.example.game";

		await sharing(false);
		await saveActivityRecord(ctx, ACTOR, "social.colibri.beta.presence.activity", KEY, record);

		const rows = await retrieve(KEY);

		expect(rows).toHaveLength(0);
		expect(announced).toHaveLength(0);
	});

	it("stores the track and tells the actor's communities", async () => {
		const KEY = "com.example.game";

		await sharing(true);
		await saveActivityRecord(ctx, ACTOR, "social.colibri.beta.presence.activity", KEY, record);

		const rows = await retrieve(KEY);

		expect(rows).toHaveLength(1);
		expect(announced.map((entry) => entry.to)).toEqual([ACTOR, COMMUNITY]);

		const presence = announced[0]?.frame.presence as Presence;

		expect(presence.currentActivities).toMatchObject([{ key: KEY, title: record.title }]);
	});

	it("serves the artwork through this appview rather than the origin", async () => {
		const KEY = "com.example.game";

		await sharing(true);

		await saveActivityRecord(ctx, ACTOR, "social.colibri.beta.presence.activity", KEY, {
			...record,
			imageUri: "https://example.org/cover.png",
			details: listening,
		});

		// appview (proxied)
		const presence = announced[0]?.frame.presence as Presence;
		const imageUri = presence.currentActivities?.[0]?.imageUri;

		expect(imageUri).toMatch(/^https:\/\/appview\.test\//);
		expect(presence.activities?.[0]?.imageUri).toMatch(/^https:\/\/appview\.test\//);
	});

	it("clears the activity when playback stops", async () => {
		const KEY = TEAL_STATUS_COLLECTION;

		await sharing(true);

		await saveActivityRecord(ctx, ACTOR, "social.colibri.beta.presence.activity", KEY, {
			...record,
			details: listening,
		});

		let rows = await retrieve(KEY);

		expect(rows).toHaveLength(1);

		await clearActivityRecord(ctx, ACTOR, "social.colibri.beta.presence.activity", KEY);

		rows = await retrieve(KEY);
		expect(rows).toHaveLength(0);

		const presence = announced.at(-1)?.frame.presence as Presence;

		expect(presence.currentActivities).toEqual([]);
	});

	it("multiple activities at the same time", async () => {
		const KEYS = [TEAL_STATUS_COLLECTION, "games.atmosphere.status"];

		await sharing(true);

		for (const key of KEYS) {
			await saveActivityRecord(ctx, ACTOR, "social.colibri.beta.presence.activity", key, record);
		}

		const presence = announced.at(-1)?.frame.presence as Presence;

		expect(presence.currentActivities?.map((activity) => activity.key).sort()).toEqual(KEYS);
	});

	it("ignores collections with no mapper", async () => {
		const KEY = "app.bsky.feed.post";
		const COLLECTION = "app.bsky.feed.post";

		await sharing(true);
		await saveActivityRecord(ctx, ACTOR, COLLECTION, KEY, record);

		const rows = await retrieve(KEY);

		expect(rows).toHaveLength(0);
		expect(announced).toHaveLength(0);
	});

	it("replaces the old game when a new one starts", async () => {
		const game = (title: string) => {
			return {
				embed: { external: { uri: "https://example.org", title } },
				createdAt: PAST,
				staleAt: SOON,
			};
		};

		await sharing(true);
		await saveActivityRecord(ctx, ACTOR, GAMES_STATUS_COLLECTION, "first", game("First Game"));
		await saveActivityRecord(ctx, ACTOR, GAMES_STATUS_COLLECTION, "second", game("Second Game"));

		expect(await retrieve("first")).toHaveLength(0);
		expect(await retrieve("second")).toHaveLength(1);
	});
});

describe("listening source", () => {
	const listening = {
		$type: "social.colibri.beta.presence.activity#listening",
		track: "Human Music",
	} as Listening;

	const playing = {
		$type: "social.colibri.beta.presence.activity#playing",
		platform: "web",
	} as Playing;

	const progress = (offset: number = 0): Progress => {
		return {
			$type: "social.colibri.beta.presence.activity#progress",
			startedAt: asDatetime(new Date(NOW + offset * 1000).toISOString()),
		};
	};

	const seedAll = async () => {
		await saveActivityRecord(
			ctx,
			ACTOR,
			"social.colibri.beta.presence.activity",
			TEAL_STATUS_COLLECTION,
			{ ...record, service: { name: "teal.fm" }, details: listening, progress: progress() },
		);

		await saveActivityRecord(
			ctx,
			ACTOR,
			"social.colibri.beta.presence.activity",
			ROCKSKY_STATUS_COLLECTION,
			{ ...record, service: { name: "Rocksky" }, details: listening, progress: progress(1) },
		);

		await saveActivityRecord(
			ctx,
			ACTOR,
			"social.colibri.beta.presence.activity",
			ATRADIO_STATUS_COLLECTION,
			{ ...record, service: { name: "ATRadio" }, details: listening, progress: progress(3) },
		);

		await saveActivityRecord(
			ctx,
			ACTOR,
			"social.colibri.beta.presence.activity",
			GAMES_STATUS_COLLECTION,
			{
				...record,
				service: { name: "atmosphere.games" },
				details: playing,
				progress: progress(-30),
			},
		);
	};

	const shown = async () => {
		return (await loadActorActivities(ctx, ACTOR)).map((activity) => activity.service?.name);
	};

	const preferring = async (listeningSource: ListeningSource) => {
		await database.db
			.update(database.tables.actorSettings)
			.set({ listeningSource })
			.where(eq(database.tables.actorSettings.did, ACTOR));
	};

	it("shows every listening activity by default", async () => {
		await sharing(true);
		await seedAll();

		expect(await shown()).toEqual(["ATRadio", "Rocksky", "teal.fm", "atmosphere.games"]);
	});

	it("shows only the preferred source when it is live", async () => {
		await sharing(true);
		await seedAll();
		await preferring("teal.fm");

		expect(await shown()).toEqual(["teal.fm", "atmosphere.games"]);
	});

	it("falls back to the newest listening activity when the preferred source is not live", async () => {
		await sharing(true);
		await seedAll();
		await preferring("teal.fm");

		await database.db
			.delete(database.tables.actorActivities)
			.where(
				and(
					eq(database.tables.actorActivities.key, TEAL_STATUS_COLLECTION),
					eq(database.tables.actorActivities.collection, "social.colibri.beta.presence.activity"),
				),
			);

		expect(await shown()).toEqual(["ATRadio", "atmosphere.games"]);
	});
});

describe("backfills", () => {
	const rockskyStatus = (extra: Record<string, unknown> = {}) => {
		return {
			$type: "app.rocksky.actor.status",
			track: {
				name: "The Diary of Jane (Single Version)",
				artist: "Breaking Benjamin",
				album: "Phobia (Explicit Version)",
				albumCoverUrl: "https://i.scdn.co/image/ab67616d0000b273742e415e7f4bc3ee0c8ad600",
				durationMs: 200597,
				source: "Rocksky (Desktop)",
				trackNumber: 2,
			},
			startedAt: "2026-08-25T13:18:51.000Z",
			...extra,
		};
	};

	it("picks up a record written before sharing was turned on", async () => {
		await sharing(true);
		published.set("social.colibri.beta.presence.activity", record);
		await backfillActivity(ctx, ACTOR);

		const rows = await retrieve("com.example.game");

		expect(rows[0]?.key).toBe("com.example.game");
	});

	it("picks up a third party record written before sharing was turned on", async () => {
		await sharing(true);
		published.set(ROCKSKY_STATUS_COLLECTION, rockskyStatus());
		await backfillActivity(ctx, ACTOR);

		const rows = await retrieve("self");

		expect(rows[0]?.key).toBe("self");
		expect(rows[0]?.collection).toBe(ROCKSKY_STATUS_COLLECTION);
	});

	it("ignores the records of someone who does not share", async () => {
		await sharing(false);
		published.set("social.colibri.beta.presence.activity", record);
		await backfillActivity(ctx, ACTOR);

		expect(await retrieve("com.example.game")).toHaveLength(0);
		expect(announced).toHaveLength(0);
	});

	it("ignores a record that has already expired", async () => {
		await sharing(true);
		published.set("social.colibri.beta.presence.activity", { ...record, expiresAt: PAST });
		await backfillActivity(ctx, ACTOR);

		expect(await retrieve("com.example.game")).toHaveLength(0);
		expect(announced).toHaveLength(0);
	});
});

describe("loadActorActivities", () => {
	it("hides an activity from someone who stopped sharing", async () => {
		await sharing(true);
		await store("com.example.game", SOON);
		expect(await loadActorActivities(ctx, ACTOR)).toHaveLength(1);

		// only the setting changes, the row is still there
		await sharing(false);
		expect(await retrieve("com.example.game")).toHaveLength(1);
		expect(await loadActorActivities(ctx, ACTOR)).toHaveLength(0);
	});

	it("hides an activity that expired but was not swept yet", async () => {
		await sharing(true);
		await store("com.example.old", PAST);
		await store("com.example.game", SOON);

		const activities = await loadActorActivities(ctx, ACTOR);

		expect(activities.map((activity) => activity.key)).toEqual(["com.example.game"]);
	});

	it("deduplicates and prefers colibri activity over mapped activity", async () => {
		await sharing(true);

		await database.db.insert(database.tables.actorActivities).values({
			did: ACTOR,
			collection: TEAL_STATUS_COLLECTION,
			key: "self",
			activity: { title: "From teal", summary: "", expiresAt: SOON },
			expiresAt: SOON,
		});

		await store(TEAL_STATUS_COLLECTION, SOON, ACTOR, { title: "From colibri" });

		const activities = await loadActorActivities(ctx, ACTOR);

		expect(activities).toMatchObject([{ key: TEAL_STATUS_COLLECTION, title: "From colibri" }]);
	});
});
