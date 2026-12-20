import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { createTtlCache } from "@colibri-social/embeds";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ServerOptions, type WebSocket, WebSocketServer } from "ws";
import type { ArtworkEntry } from "./activity-artwork.js";
import type { AppContext } from "./context.js";
import { eventTime, Jetstream } from "./jetstream.js";
import { isLegacyJetstreamUrl, jetstreamEndpoint } from "./jetstream-url.js";

const DID = "did:plc:subjectaaaaaaaaaaaaaaaaaaaa";
const CURSOR_KEY = "jetstream.cursor";

let database: TestDatabase;
let server: WebSocketServer;
let connections: WebSocket[];
let requests: URL[];
let jetstream: Jetstream;
let upgradeServer: Server | null;
let userFrames: Array<{ did: string; frame: Record<string, unknown> }> = [];
let declaredUpdates: Array<{ did: string; appviews: string[] }> = [];

const identityFrame = (seq: number, did = DID) => {
	return JSON.stringify({
		$type: "message",
		payload: {
			$type: "network.bsky.jetstream.subscribeEvents#identity",
			did,
			identity: { did, seq: seq + 1_000_000, time: "2026-08-23T01:17:43.936Z" },
			seq,
			time: "2026-08-23T01:17:44.164880Z",
		},
	});
};

const accountFrame = (seq: number, active: boolean, status?: string) => {
	return JSON.stringify({
		$type: "message",
		payload: {
			$type: "network.bsky.jetstream.subscribeEvents#account",
			account: {
				active,
				...(status ? { status } : {}),
				did: DID,
				seq: seq + 1_000_000,
				time: "2026-08-23T01:17:43.936Z",
			},
			did: DID,
			seq,
			time: "2026-08-23T01:17:44.165065Z",
		},
	});
};

const commitFrame = (
	seq: number,
	collection: string,
	operation: "create" | "update" | "delete",
	record?: Record<string, unknown>,
	did = DID,
	rkey = "self",
) => {
	return JSON.stringify({
		$type: "message",
		payload: {
			$type: "network.bsky.jetstream.subscribeEvents#commit",
			did,
			collection,
			operation,
			rkey,
			rev: "3lkrevxxxxxxx",
			...(record ? { record } : {}),
			seq,
			time: "2026-08-23T01:17:44.164880Z",
		},
	});
};

const cacheProfile = async (colibri: unknown, bsky: unknown, did = DID) => {
	await database.db.insert(database.tables.profileCache).values({
		did,
		colibri: colibri as Record<string, unknown>,
		bsky: bsky as Record<string, unknown>,
		fetchedAt: "2020-01-01T00:00:00.000Z",
	});
};

const cachedProfile = async (did = DID) => {
	const [row] = await database.db
		.select()
		.from(database.tables.profileCache)
		.where(eq(database.tables.profileCache.did, did));

	return row ?? null;
};

const contextFor = (url: string): AppContext => {
	return {
		config: {
			JETSTREAM_ENABLED: true,
			JETSTREAM_URL: url,
			PUBLIC_URL: "https://appview.test",
			SIGNING_KEY: "abcdef0123456789",
		},
		database,
		announce: {
			toUser: (did: string, frame: Record<string, unknown>) => userFrames.push({ did, frame }),
			toCommunity: () => {},
		},
		loader: { community: async () => null },
		declaredAppviews: {
			update: async (did: string, appviews: string[]) => {
				declaredUpdates.push({ did, appviews });
			},
		},
		artwork: createTtlCache<ArtworkEntry>(),
		identity: { resolveDid: async () => ({ pds: null }) },
		log: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} },
	} as unknown as AppContext;
};

const settle = () => {
	return new Promise((resolve) => setTimeout(resolve, 50));
};

const waitForConnection = async () => {
	for (let attempt = 0; attempt < 100 && connections.length === 0; attempt += 1) await settle();

	if (connections.length === 0) throw new Error("the client never connected");

	return connections[0] as WebSocket;
};

const storedCursor = async () => {
	const [row] = await database.db
		.select()
		.from(database.tables.serviceState)
		.where(eq(database.tables.serviceState.key, CURSOR_KEY));

	return row?.value ?? null;
};

const listen = async (options: ServerOptions = {}) => {
	server = new WebSocketServer({ port: 0, ...options });

	server.on("connection", (socket, request) => {
		requests.push(new URL(request.url ?? "/", "http://localhost"));
		connections.push(socket);
	});

	await new Promise((resolve) => server.once("listening", resolve));
};

beforeEach(async () => {
	declaredUpdates = [];
	database = await openTestDatabase();
	connections = [];
	requests = [];
	upgradeServer = null;
	await listen();
});

afterEach(async () => {
	await jetstream?.stop();
	await new Promise((resolve) => server.close(resolve));

	if (upgradeServer) await new Promise((resolve) => upgradeServer?.close(() => resolve(null)));

	await database.destroy();
});

const startAgainstServer = async (options = {}) => {
	const { port } = server.address() as AddressInfo;

	jetstream = new Jetstream(contextFor(`ws://127.0.0.1:${port}`), options);
	await jetstream.start();

	return waitForConnection();
};

const waitFor = async (done: () => boolean, attempts = 160) => {
	for (let attempt = 0; attempt < attempts && !done(); attempt += 1) await settle();

	return done();
};

type Rejection = { status: number; body: string };

const startRejectingJetstream = async (rejectionFor: (url: URL) => Rejection | null) => {
	const sockets = new WebSocketServer({ noServer: true });
	const http = createServer();

	upgradeServer = http;

	http.on("upgrade", (request, socket, head) => {
		const url = new URL(request.url ?? "/", "http://localhost");

		requests.push(url);

		const rejection = rejectionFor(url);

		if (rejection) {
			socket.end(
				`HTTP/1.1 ${rejection.status} Bad Request\r\n` +
					"content-type: application/json\r\n" +
					`content-length: ${Buffer.byteLength(rejection.body)}\r\n` +
					"connection: close\r\n\r\n" +
					rejection.body,
			);

			return;
		}

		sockets.handleUpgrade(request, socket, head, (accepted) => connections.push(accepted));
	});

	await new Promise((resolve) => http.listen(0, () => resolve(null)));

	const { port } = http.address() as AddressInfo;

	jetstream = new Jetstream(contextFor(`ws://127.0.0.1:${port}`));
	await jetstream.start();
};

describe("rejected handshakes", () => {
	const cursorTooOld: Rejection = {
		status: 400,
		body: JSON.stringify({
			error: "CursorTooOld",
			message: "subscribe: cursor too old: cursor 1 below lookback floor 26138756062",
		}),
	};

	it("drops a cursor the server says is too old and resubscribes from live", async () => {
		await database.db.insert(database.tables.serviceState).values({
			key: CURSOR_KEY,
			value: "1",
			updatedAt: new Date().toISOString(),
		});

		await startRejectingJetstream((url) => (url.searchParams.has("cursor") ? cursorTooOld : null));

		expect(await waitFor(() => connections.length === 1)).toBe(true);
		expect((requests[0] as URL).searchParams.get("cursor")).toBe("1");
		expect((requests[1] as URL).searchParams.has("cursor")).toBe(false);
		expect(await storedCursor()).toBeNull();
	});

	it("keeps one reconnect in flight instead of forking on every rejection", async () => {
		let rejectFirst = true;

		await startRejectingJetstream(() => {
			if (!rejectFirst) return null;

			rejectFirst = false;

			return cursorTooOld;
		});

		expect(await waitFor(() => connections.length === 1)).toBe(true);
		await waitFor(() => false, 60);
		expect(requests).toHaveLength(2);
		expect(connections).toHaveLength(1);
	}, 12_000);
});

describe("liveness", () => {
	const heartbeat = {
		heartbeatMs: 50,
		idleTimeoutMs: 200,
	};

	it("drops a connection that goes silent and resumes from the last cursor", async () => {
		await new Promise((resolve) => server.close(resolve));
		await listen({ autoPong: false });

		const socket = await startAgainstServer(heartbeat);

		socket.send(identityFrame(42));

		expect(await waitFor(() => connections.length === 2)).toBe(true);
		expect((requests[1] as URL).searchParams.get("cursor")).toBe("42");
	}, 12_000);

	it("keeps a quiet connection that answers pings", async () => {
		await startAgainstServer(heartbeat);
		await waitFor(() => false, 12);

		expect(requests).toHaveLength(1);
		expect(connections).toHaveLength(1);
	});
});

describe("backpressure", () => {
	let release: () => void = () => {};
	let deletes = 0;

	const gatedContext = (url: string): AppContext => {
		const base = contextFor(url);

		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});

		const db = new Proxy(database.db, {
			get: (target, key, receiver) => {
				if (key !== "delete") return Reflect.get(target, key, receiver);

				return () => ({
					where: async () => {
						deletes += 1;
						await gate;
					},
				});
			},
		});

		return { ...base, database: { ...database, db } } as AppContext;
	};

	const startGated = async (options = {}) => {
		const { port } = server.address() as AddressInfo;

		jetstream = new Jetstream(gatedContext(`ws://127.0.0.1:${port}`), options);
		await jetstream.start();

		return waitForConnection();
	};

	beforeEach(() => {
		deletes = 0;
	});

	it("stops reading frames while the event limit is in flight", async () => {
		const socket = await startGated({ maxInFlight: 2 });

		for (let seq = 1; seq <= 5; seq += 1) {
			socket.send(identityFrame(seq, `did:plc:subject${seq}aaaaaaaaaaaaaaaaaaa`));
			await settle();
		}

		expect(deletes).toBe(2);

		release();

		expect(await waitFor(() => deletes === 10)).toBe(true);
	});

	it("keeps a paused connection open past the idle timeout", async () => {
		await new Promise((resolve) => server.close(resolve));
		await listen({ autoPong: false });

		const socket = await startGated({
			maxInFlight: 1,
			heartbeatMs: 50,
			idleTimeoutMs: 200,
		});

		socket.send(identityFrame(1));
		await waitFor(() => false, 10);

		expect(socket.readyState).toBe(socket.OPEN);

		release();
	});
});

describe("endpoint", () => {
	it("appends the v2 subscription path to a bare host", () => {
		expect(jetstreamEndpoint("wss://jetstream.us-west.bsky.network").toString()).toBe(
			"wss://jetstream.us-west.bsky.network/xrpc/network.bsky.jetstream.subscribeEvents",
		);
	});

	it("leaves an explicit path alone", () => {
		const explicit = "wss://jetstream.internal/xrpc/network.bsky.jetstream.subscribeEvents";

		expect(jetstreamEndpoint(explicit).toString()).toBe(explicit);
	});

	it("recognises the legacy v1 endpoint", () => {
		expect(isLegacyJetstreamUrl("wss://jetstream1.us-east.bsky.network/subscribe")).toBe(true);
		expect(isLegacyJetstreamUrl("wss://jetstream.us-west.bsky.network")).toBe(false);
	});
});

describe("subscription", () => {
	it("asks for identity, account, profile, AppView, listening and emoji commits only", async () => {
		await startAgainstServer();

		const request = requests[0] as URL;

		expect(request.pathname).toBe("/xrpc/network.bsky.jetstream.subscribeEvents");
		expect(request.searchParams.getAll("kinds")).toEqual(["commit", "identity", "account"]);

		expect(request.searchParams.getAll("collections")).toEqual([
			"social.colibri.beta.actor.profile",
			"social.colibri.beta.actor.appview",
			"app.bsky.actor.profile",
			"social.colibri.beta.presence.activity",
			"fm.teal.actor.status",
			"fm.teal.alpha.actor.status",
			"app.rocksky.actor.status",
			"fm.atradio.actor.status",
			"games.atmosphere.status",
			"blue.moji.collection.item",
			"blue.moji.packs.pack",
			"blue.moji.packs.packitem",
		]);

		expect(request.searchParams.has("wantedCollections")).toBe(false);
	});

	it("negotiates the xrpc.v1.json subprotocol", async () => {
		const socket = await startAgainstServer();

		expect(socket.protocol).toBe("xrpc.v1.json");
	});

	it("resumes from a stored cursor", async () => {
		await database.db.insert(database.tables.serviceState).values({
			key: CURSOR_KEY,
			value: "24990989093",
			updatedAt: new Date().toISOString(),
		});

		await startAgainstServer();
		expect((requests[0] as URL).searchParams.get("cursor")).toBe("24990989093");
	});

	it("carries a legacy microsecond cursor over unchanged", async () => {
		await database.db.insert(database.tables.serviceState).values({
			key: CURSOR_KEY,
			value: "1787443064164880",
			updatedAt: new Date().toISOString(),
		});

		await startAgainstServer();
		expect((requests[0] as URL).searchParams.get("cursor")).toBe("1787443064164880");
	});
});

describe("events", () => {
	it("forgets cached identity and profile rows on an identity event", async () => {
		await database.db.insert(database.tables.identityCache).values({
			did: DID,
			handle: "old.test",
			pds: "https://pds.test",
			signingKey: "did:key:zzz",
			fetchedAt: new Date().toISOString(),
		});

		const identified: string[] = [];

		const socket = await startAgainstServer({
			onIdentity: (did: string) => identified.push(did),
		});

		socket.send(identityFrame(24990989093));
		await settle();

		const rows = await database.db
			.select()
			.from(database.tables.identityCache)
			.where(eq(database.tables.identityCache.did, DID));

		expect(rows).toHaveLength(0);
		expect(identified).toEqual([DID]);
	});

	it("reports an account that is no longer active", async () => {
		const gone: string[] = [];

		const socket = await startAgainstServer({
			onAccountGone: (did: string) => gone.push(did),
		});

		socket.send(accountFrame(24990989096, true));
		await settle();
		expect(gone).toEqual([]);

		socket.send(accountFrame(24990989097, false, "deleted"));
		await settle();
		expect(gone).toEqual([DID]);
	});

	it("ignores a frame that is not a message envelope", async () => {
		const identified: string[] = [];

		const socket = await startAgainstServer({
			onIdentity: (did: string) => identified.push(did),
		});

		socket.send(
			JSON.stringify({
				$type: "error",
				error: "ConsumerTooSlow",
				message: "too slow",
			}),
		);

		socket.send(JSON.stringify({ notAFrame: true }));
		socket.send("this is not json");
		await settle();

		expect(identified).toEqual([]);
	});

	it("does not advance the cursor for an info frame", async () => {
		const socket = await startAgainstServer();

		socket.send(identityFrame(24990989093));
		await settle();

		socket.send(
			JSON.stringify({
				$type: "message",
				payload: {
					$type: "network.bsky.jetstream.subscribeEvents#info",
					name: "OutdatedCursor",
					message: "clamped to the retention floor",
				},
			}),
		);

		await settle();

		await jetstream.stop();
		expect(await storedCursor()).toBe("24990989093");
	});

	it("persists the last cursor it saw when it stops", async () => {
		const socket = await startAgainstServer();

		socket.send(identityFrame(24990989093));
		socket.send(identityFrame(24990989099));
		await settle();
		expect(await storedCursor()).toBeNull();

		await jetstream.stop();
		expect(await storedCursor()).toBe("24990989099");
	});
});

describe("AppView declarations", () => {
	const APPVIEW = "social.colibri.beta.actor.appview";

	it("updates the declared AppViews from a commit and clears them on delete", async () => {
		const socket = await startAgainstServer();

		socket.send(
			commitFrame(1, APPVIEW, "create", { $type: APPVIEW, appviews: ["did:web:home.example"] }),
		);

		socket.send(commitFrame(2, APPVIEW, "delete"));
		await settle();

		expect(declaredUpdates).toEqual([
			{ did: DID, appviews: ["did:web:home.example"] },
			{ did: DID, appviews: [] },
		]);
	});

	it("ignores a record that isn't the self record", async () => {
		const socket = await startAgainstServer();

		socket.send(commitFrame(1, APPVIEW, "create", { appviews: [] }, DID, "other"));
		await settle();

		expect(declaredUpdates).toEqual([]);
	});
});

describe("profile commits", () => {
	const COLIBRI = "social.colibri.beta.actor.profile";
	const BSKY = "app.bsky.actor.profile";

	it("replaces the cached colibri profile in place, leaving the bluesky one alone", async () => {
		await cacheProfile({ displayName: "old" }, { displayName: "bsky" });

		const socket = await startAgainstServer();

		socket.send(commitFrame(1, COLIBRI, "update", { $type: COLIBRI, displayName: "new" }));
		await settle();

		const row = await cachedProfile();

		expect(row?.colibri).toMatchObject({ displayName: "new" });
		expect(row?.bsky).toMatchObject({ displayName: "bsky" });
		expect(row?.fetchedAt).not.toBe("2020-01-01T00:00:00.000Z");
	});

	it("replaces the cached bluesky profile without touching the colibri one", async () => {
		await cacheProfile({ displayName: "colibri" }, { displayName: "old" });

		const socket = await startAgainstServer();

		socket.send(commitFrame(1, BSKY, "update", { $type: BSKY, displayName: "new" }));
		await settle();

		const row = await cachedProfile();

		expect(row?.colibri).toMatchObject({ displayName: "colibri" });
		expect(row?.bsky).toMatchObject({ displayName: "new" });
	});

	it("clears the column a delete removed", async () => {
		await cacheProfile({ displayName: "colibri" }, { displayName: "bsky" });

		const socket = await startAgainstServer();

		socket.send(commitFrame(1, COLIBRI, "delete"));
		await settle();

		const row = await cachedProfile();

		expect(row?.colibri).toBeNull();
		expect(row?.bsky).toMatchObject({ displayName: "bsky" });
	});

	it("does not start caching a profile for someone it holds no row for", async () => {
		const socket = await startAgainstServer();

		socket.send(
			commitFrame(1, COLIBRI, "create", {
				$type: COLIBRI,
				displayName: "stranger",
			}),
		);

		await settle();

		expect(await cachedProfile()).toBeNull();
	});

	it("ignores a commit in a collection it did not ask for", async () => {
		await cacheProfile({ displayName: "colibri" }, { displayName: "bsky" });

		const socket = await startAgainstServer();

		socket.send(commitFrame(1, "app.bsky.feed.post", "create", { text: "hello" }));
		await settle();

		const row = await cachedProfile();

		expect(row?.colibri).toMatchObject({ displayName: "colibri" });
		expect(row?.fetchedAt).toBe("2020-01-01T00:00:00.000Z");
	});

	it("still advances the cursor over a profile commit", async () => {
		const socket = await startAgainstServer();

		socket.send(commitFrame(24990989093, COLIBRI, "update", { $type: COLIBRI }));
		await settle();

		await jetstream.stop();
		expect(await storedCursor()).toBe("24990989093");
	});
});

describe("listening commits", () => {
	const ROCKSKY = "app.rocksky.actor.status";
	const ATRADIO = "fm.atradio.actor.status";
	const GAMES = "games.atmosphere.status";

	const shares = () => {
		return database.db
			.insert(database.tables.actorSettings)
			.values({ did: DID, shareActivity: true })
			.onConflictDoUpdate({
				target: database.tables.actorSettings.did,
				set: { shareActivity: true },
			});
	};

	const storedActivity = async () => {
		const [row] = await database.db
			.select()
			.from(database.tables.actorActivities)
			.where(eq(database.tables.actorActivities.did, DID));

		return row ?? null;
	};

	it("stores the track a rocksky commit carries", async () => {
		await shares();

		const socket = await startAgainstServer();

		socket.send(
			commitFrame(1, ROCKSKY, "create", {
				$type: ROCKSKY,
				track: {
					name: "The Diary of Jane",
					artist: "Breaking Benjamin",
					durationMs: 200597,
					albumCoverUrl: "https://i.scdn.co/image/ab67616d0000b273742e415e7f4bc3ee0c8ad600",
				},
				startedAt: new Date(Date.now() - 10_000).toISOString(),
			}),
		);

		await settle();

		const row = await storedActivity();

		expect(row?.collection).toBe("app.rocksky.actor.status");
		expect(row?.activity?.title).toBe("The Diary of Jane");
	});

	it("stores the station an atradio commit carries", async () => {
		await shares();

		const socket = await startAgainstServer();

		socket.send(
			commitFrame(1, ATRADIO, "create", {
				$type: ATRADIO,
				station: {
					name: "Rock Antenne",
					genre: "rock",
					homepage: "http://www.rockantenne.de/",
				},
				playedAt: new Date().toISOString(),
			}),
		);

		await settle();

		const row = await storedActivity();

		expect(row?.collection).toBe("fm.atradio.actor.status");
		expect(row?.activity?.link).toBe("http://www.rockantenne.de/");
	});

	it("stores the game a games commit carries", async () => {
		await shares();

		const socket = await startAgainstServer();

		socket.send(
			commitFrame(1, GAMES, "create", {
				$type: GAMES,
				embed: {
					external: {
						uri: "https://cartridge.dev/game/wuthering-waves",
						title: "Wuthering Waves",
					},
				},
				createdAt: new Date().toISOString(),
				staleAt: new Date(Date.now() + 600_000).toISOString(),
			}),
		);

		await settle();

		const row = await storedActivity();

		expect(row?.collection).toBe("games.atmosphere.status");

		expect(row?.activity).toMatchObject({
			title: "Wuthering Waves",
			details: { $type: "social.colibri.beta.presence.activity#playing" },
		});
	});

	it("clears the activity when the record is deleted", async () => {
		await shares();

		const socket = await startAgainstServer();

		socket.send(
			commitFrame(1, ATRADIO, "create", {
				$type: ATRADIO,
				station: { name: "Rock Antenne", genre: "rock" },
				playedAt: new Date().toISOString(),
			}),
		);

		await settle();
		expect(await storedActivity()).not.toBeNull();

		socket.send(commitFrame(2, ATRADIO, "delete"));
		await settle();

		expect(await storedActivity()).toBeNull();
	});

	it("stores nothing for someone who does not share their listening", async () => {
		const socket = await startAgainstServer();

		socket.send(
			commitFrame(1, ROCKSKY, "create", {
				$type: ROCKSKY,
				track: {
					name: "The Diary of Jane",
					artist: "Breaking Benjamin",
					albumCoverUrl: "https://i.scdn.co/image/ab67616d0000b273742e415e7f4bc3ee0c8ad600",
				},
				startedAt: new Date().toISOString(),
			}),
		);

		await settle();

		expect(await storedActivity()).toBeNull();
	});
});

describe("emoji commits", () => {
	const ITEM = "blue.moji.collection.item";
	const BLOB = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiibsojllbf5xhqzy6a";

	const wave = {
		$type: ITEM,
		name: ":wave:",
		createdAt: "2026-10-18T00:00:00.000Z",
		formats: {
			$type: "blue.moji.collection.item#formats_v1",
			png_128: { $type: "blob", ref: { $link: BLOB }, mimeType: "image/png", size: 10 },
		},
	};

	const track = () => {
		return database.db
			.insert(database.tables.emojiBackfills)
			.values({ owner: DID, completedAt: "2026-10-18T00:00:00.000Z" });
	};

	const storedItems = () => {
		return database.db
			.select()
			.from(database.tables.emojiItems)
			.where(eq(database.tables.emojiItems.owner, DID));
	};

	beforeEach(() => {
		userFrames = [];
	});

	it("stores an emoji of a tracked repo and tells its owner", async () => {
		await track();

		const socket = await startAgainstServer({ emojiAnnounceDelayMs: 20 });

		socket.send(commitFrame(1, ITEM, "create", wave, DID, "wave"));

		await vi.waitFor(() => expect(userFrames).toHaveLength(1), { timeout: 5_000 });

		const rows = await storedItems();

		expect(rows.map((row) => [row.rkey, row.name, row.provider])).toEqual([
			["wave", "wave", "blue.moji"],
		]);

		expect(userFrames).toHaveLength(1);
		expect(userFrames[0]?.frame.$type).toBe("social.colibri.beta.sync.defs#emojiLibraryEvent");
	});

	it("sends a fresh library to followers of the changed repo and nobody else", async () => {
		const FOLLOWER = "did:plc:followeraaaaaaaaaaaaaaaaaa";
		const BYSTANDER = "did:plc:bystanderaaaaaaaaaaaaaaaaa";

		await track();

		await database.db.insert(database.tables.emojiFollows).values([
			{
				follower: FOLLOWER,
				rkey: "3kfollow",
				subject: `at://${DID}/${ITEM}/wave`,
				subjectOwner: DID,
				createdAt: "2026-10-18T00:00:00.000Z",
			},
			{
				follower: BYSTANDER,
				rkey: "3kother",
				subject: `at://did:plc:elsewhereaaaaaaaaaaaaaaaa/${ITEM}/owl`,
				subjectOwner: "did:plc:elsewhereaaaaaaaaaaaaaaaa",
				createdAt: "2026-10-18T00:00:00.000Z",
			},
		]);

		const socket = await startAgainstServer({ emojiAnnounceDelayMs: 20 });

		socket.send(commitFrame(1, ITEM, "create", wave, DID, "wave"));

		await vi.waitFor(
			() => expect(userFrames.map((entry) => entry.did).sort()).toEqual([DID, FOLLOWER].sort()),
			{ timeout: 5_000 },
		);

		const follower = userFrames.find((entry) => entry.did === FOLLOWER)?.frame as {
			$type: string;
			library: { follows: Array<{ state: string; emojis: Array<{ name: string }> }> };
		};

		expect(follower.$type).toBe("social.colibri.beta.sync.defs#emojiLibraryEvent");
		expect(follower.library.follows).toHaveLength(1);
		expect(follower.library.follows[0]?.state).toBe("available");
		expect(follower.library.follows[0]?.emojis.map((emoji) => emoji.name)).toEqual(["wave"]);
	});

	it("tells the owner once about a burst of emoji commits", async () => {
		await track();

		const socket = await startAgainstServer({ emojiAnnounceDelayMs: 200 });

		for (let seq = 1; seq <= 25; seq += 1) {
			socket.send(commitFrame(seq, ITEM, "create", { ...wave, name: `:e${seq}:` }, DID, `e${seq}`));
		}

		await vi.waitFor(async () => expect(await storedItems()).toHaveLength(25), {
			timeout: 5_000,
		});

		await vi.waitFor(() => expect(userFrames).toHaveLength(1), { timeout: 5_000 });
		await new Promise((resolve) => setTimeout(resolve, 400));

		expect(userFrames.map((entry) => entry.did)).toEqual([DID]);
	});

	it("ignores emoji of a repo nobody asked for", async () => {
		const socket = await startAgainstServer({ emojiAnnounceDelayMs: 20 });

		socket.send(commitFrame(1, ITEM, "create", wave, DID, "wave"));
		await settle();

		expect(await storedItems()).toEqual([]);
		expect(userFrames).toEqual([]);
	});

	it("drops an emoji when its record is deleted", async () => {
		await track();

		const socket = await startAgainstServer({ emojiAnnounceDelayMs: 20 });

		socket.send(commitFrame(1, ITEM, "create", wave, DID, "wave"));

		await vi.waitFor(async () => expect(await storedItems()).toHaveLength(1), {
			timeout: 5_000,
		});

		socket.send(commitFrame(2, ITEM, "delete", undefined, DID, "wave"));

		await vi.waitFor(async () => expect(await storedItems()).toEqual([]), {
			timeout: 5_000,
		});
	});
});

describe("eventTime", () => {
	it("reads the event's own time, then the identity or account time", () => {
		expect(eventTime({ seq: 1, time: "2026-08-23T01:17:44.164880Z" })).toBe(
			Date.parse("2026-08-23T01:17:44.164Z"),
		);

		expect(eventTime({ seq: 1, identity: { time: "2026-08-23T01:17:43.936Z" } })).toBe(
			Date.parse("2026-08-23T01:17:43.936Z"),
		);

		expect(eventTime({ seq: 1, time: "soon" })).toBeNull();
		expect(eventTime({ seq: 1 })).toBeNull();
	});
});
