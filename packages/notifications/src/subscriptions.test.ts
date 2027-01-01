import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NotificationDeps } from "./deps.js";
import {
	listSubscriptionsForActor,
	registerApns,
	registerFcm,
	registerWebPush,
	unregisterApns,
	unregisterFcm,
	unregisterWebPush,
} from "./subscriptions.js";

const ACTOR = "did:plc:actor000000000000000000000";
const NOW = "2026-08-23T00:00:00.000Z";

let database: TestDatabase;
let deps: NotificationDeps;

beforeEach(async () => {
	database = await openTestDatabase();

	deps = {
		db: database.db,
		tables: database.tables,
		now: () => NOW,
		mayRead: async () => true,
	};
});

afterEach(async () => {
	await database.destroy();
});

describe("registerWebPush", () => {
	it("stores a new subscription", async () => {
		await registerWebPush(deps, {
			actor: ACTOR,
			platform: "web",
			endpoint: "https://push.example/a",
			p256dh: "p1",
			auth: "a1",
		});

		const rows = await listSubscriptionsForActor(deps, ACTOR);

		expect(rows).toHaveLength(1);
		expect(rows[0]?.provider).toBe("webpush");
	});

	it("updates rather than duplicates when the same endpoint registers again", async () => {
		await registerWebPush(deps, {
			actor: ACTOR,
			platform: "web",
			endpoint: "https://push.example/a",
			p256dh: "p1",
			auth: "a1",
		});

		await registerWebPush(deps, {
			actor: ACTOR,
			platform: "web",
			endpoint: "https://push.example/a",
			p256dh: "p2",
			auth: "a2",
		});

		const rows = await listSubscriptionsForActor(deps, ACTOR);

		expect(rows).toHaveLength(1);
		expect(rows[0]?.p256dh).toBe("p2");
	});
});

describe("registerFcm", () => {
	it("updates rather than duplicates when the same token registers again", async () => {
		await registerFcm(deps, { actor: ACTOR, platform: "android", token: "token-1" });
		await registerFcm(deps, { actor: ACTOR, platform: "android", token: "token-1" });

		const rows = await listSubscriptionsForActor(deps, ACTOR);

		expect(rows).toHaveLength(1);
		expect(rows[0]?.provider).toBe("fcm");
	});
});

describe("unregistering", () => {
	it("is idempotent for web push", async () => {
		await registerWebPush(deps, {
			actor: ACTOR,
			platform: "web",
			endpoint: "https://push.example/a",
			p256dh: "p1",
			auth: "a1",
		});

		await unregisterWebPush(deps, ACTOR, "https://push.example/a");
		await expect(unregisterWebPush(deps, ACTOR, "https://push.example/a")).resolves.toBeUndefined();
		expect(await listSubscriptionsForActor(deps, ACTOR)).toHaveLength(0);
	});

	it("is idempotent for fcm", async () => {
		await registerFcm(deps, { actor: ACTOR, platform: "android", token: "token-1" });

		await unregisterFcm(deps, ACTOR, "token-1");
		await expect(unregisterFcm(deps, ACTOR, "token-1")).resolves.toBeUndefined();
		expect(await listSubscriptionsForActor(deps, ACTOR)).toHaveLength(0);
	});

	it("unregistering an endpoint that was never registered does nothing", async () => {
		await expect(
			unregisterWebPush(deps, ACTOR, "https://push.example/missing"),
		).resolves.toBeUndefined();
	});
});

describe("registerApns", () => {
	const token = "AB".repeat(32);

	it("stores the token lowercased with its environment and upserts on re-register", async () => {
		await registerApns(deps, { actor: ACTOR, platform: "ios", token, environment: "sandbox" });
		await registerApns(deps, { actor: ACTOR, platform: "ios", token, environment: "production" });

		const rows = await listSubscriptionsForActor(deps, ACTOR);

		expect(rows).toHaveLength(1);

		expect(rows[0]).toMatchObject({
			provider: "apns",
			token: token.toLowerCase(),
			environment: "production",
		});
	});

	it("unregisters regardless of token case", async () => {
		await registerApns(deps, { actor: ACTOR, platform: "macos", token, environment: "production" });
		await unregisterApns(deps, ACTOR, token);

		expect(await listSubscriptionsForActor(deps, ACTOR)).toHaveLength(0);
	});
});

describe("registering the same device twice at once", () => {
	const actors = ["did:plc:alice", "did:plc:bob"];

	const rows = () => {
		return database.db.select().from(database.tables.pushSubscriptions);
	};

	it("leaves one web push subscription", async () => {
		await Promise.all(
			actors.map((actor) => {
				return registerWebPush(deps, {
					actor,
					platform: "web",
					endpoint: "https://push.example/shared",
					p256dh: "key",
					auth: "auth",
				});
			}),
		);

		expect(await rows()).toHaveLength(1);
	});

	it("leaves one fcm subscription", async () => {
		await Promise.all(
			actors.map((actor) => registerFcm(deps, { actor, platform: "android", token: "shared" })),
		);

		expect(await rows()).toHaveLength(1);
	});

	it("leaves one apns subscription", async () => {
		await Promise.all(
			actors.map((actor) => {
				return registerApns(deps, {
					actor,
					platform: "ios",
					token: "ABCDEF",
					environment: "production",
				});
			}),
		);

		expect(await rows()).toHaveLength(1);
	});
});
