import { JoseKey, TokenInvalidError } from "@atproto/oauth-client-node";
import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { HostAuthorizationLost, SecretBox } from "@colibri-social/community";
import type { Auth } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	clusterRequestLock,
	HOST_OAUTH_PATHS,
	HostOAuth,
	hostOAuthScope,
	oauthHostSession,
	refreshLockKey,
} from "./host-oauth.js";

const PUBLIC_URL = "https://spaces-api.colibri.test";

let database: TestDatabase;

const create = async () => {
	const key = await JoseKey.generate(["ES256"], "host-test");

	return HostOAuth.create({
		database,
		secrets: await SecretBox.fromBase64(SecretBox.generateKeyBase64()),
		publicUrl: PUBLIC_URL,
		privateKey: JSON.stringify(key.privateJwk),
		keyId: "host-test",
		plcUrl: "https://plc.directory",
		handleOf: async (did) => did,
		onLost: () => {},
		mayRefresh: async () => true,
		log: { warn: vi.fn() },
	});
};

beforeEach(async () => {
	database = await openTestDatabase();
});

afterEach(async () => {
	await database.destroy();
});

describe("host sign-in client", () => {
	it("publishes confidential client metadata under the AppView's own URL", async () => {
		const oauth = await create();

		expect(oauth.clientMetadata).toMatchObject({
			client_id: `${PUBLIC_URL}${HOST_OAUTH_PATHS.metadata}`,
			client_uri: PUBLIC_URL,
			redirect_uris: [`${PUBLIC_URL}${HOST_OAUTH_PATHS.callback}`],
			jwks_uri: `${PUBLIC_URL}${HOST_OAUTH_PATHS.jwks}`,
			token_endpoint_auth_method: "private_key_jwt",
			dpop_bound_access_tokens: true,
			scope: hostOAuthScope(),
		});
	});

	it("asks for the Space's own records and emoji, and nothing wider", () => {
		expect(hostOAuthScope().split(" ")).toEqual([
			"atproto",
			"blob:*/*",
			"repo:social.colibri.beta.community.host",
			"repo:blue.moji.collection.item",
			"repo:blue.moji.packs.pack",
			"repo:blue.moji.packs.packitem",
			"include:social.colibri.beta.permissionHost",
		]);
	});

	it("publishes only the public half of its key", async () => {
		const oauth = await create();

		const { keys } = JSON.parse(JSON.stringify(oauth.jwks)) as {
			keys: Array<Record<string, unknown>>;
		};

		expect(keys).toHaveLength(1);
		expect(keys[0]).toMatchObject({ kid: "host-test", kty: "EC" });
		expect(keys[0]).not.toHaveProperty("d");
	});
});

const fetchOf = (auth: Auth) => {
	if (auth.kind !== "fetch") throw new Error("expected a fetch auth");

	return auth.fetch;
};

const fakeSession = (key: string) => {
	return {
		fetchHandler: vi.fn(async () => new Response(key)),
	};
};

describe("host session", () => {
	it("signs every call with the session stored at that moment", async () => {
		const first = fakeSession("old key");
		const second = fakeSession("new key");
		const restore = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
		const session = oauthHostSession("did:plc:host", "host.test", restore, () => {});

		const read = (auth: Auth) => {
			return fetchOf(auth)("https://pds.test/xrpc/a").then((response) => response.text());
		};

		expect(await session.run(read)).toBe("old key");
		expect(await session.run(read)).toBe("new key");
		expect(restore).toHaveBeenCalledTimes(2);
	});

	it("passes the path and query to the session, which picks the server", async () => {
		const stored = fakeSession("key");

		const session = oauthHostSession(
			"did:plc:host",
			"host.test",
			async () => stored,
			() => {},
		);

		const init = { method: "POST" };

		await session.run(async (auth) => {
			await fetchOf(auth)("https://pds.test/xrpc/a?space=at%3Aspace%2Fb&limit=1", init);
			await fetchOf(auth)(new URL("https://pds.test/xrpc/b"));
			await fetchOf(auth)(new Request("https://pds.test/xrpc/c?d=e"));
		});

		expect(stored.fetchHandler.mock.calls).toEqual([
			["/xrpc/a?space=at%3Aspace%2Fb&limit=1", init],
			["/xrpc/b", undefined],
			["/xrpc/c?d=e", undefined],
		]);
	});

	it("reports a lost authorization when restoring fails for good", async () => {
		const onLost = vi.fn();

		const restore = vi.fn(async () => {
			throw new TokenInvalidError("did:plc:host");
		});

		const session = oauthHostSession("did:plc:host", "host.test", restore, onLost);

		await expect(session.run(async () => "never")).rejects.toBeInstanceOf(HostAuthorizationLost);
		expect(onLost).toHaveBeenCalledOnce();
	});
});

describe("host session store", () => {
	it("knows whether a sign-in is stored for a community", async () => {
		const oauth = await create();
		const table = database.tables.hostOauthSessions;

		expect(await oauth.hasSession("did:plc:host")).toBe(false);

		await database.primary.insert(table).values({
			sub: "did:plc:host",
			ciphertextBase64: "c2VhbGVk",
			nonceBase64: "bm9uY2U=",
			updatedAt: new Date().toISOString(),
		});

		expect(await oauth.hasSession("did:plc:host")).toBe(true);
	});
});

describe("cluster refresh lock", () => {
	it("keys each name into its own advisory lock", () => {
		expect(refreshLockKey("did:plc:a")).not.toBe(refreshLockKey("did:plc:b"));
		expect(refreshLockKey("did:plc:a")).toBe(refreshLockKey("did:plc:a"));
		expect(Number.isSafeInteger(refreshLockKey("did:plc:a"))).toBe(true);
	});

	it("waits for another holder and gives up after the wait", async () => {
		let held = true;

		const lock = clusterRequestLock(
			{
				advisoryLock: () => ({
					held: false,
					tryAcquire: async () => !held,
					release: async () => {},
					onLost: () => () => {},
				}),
			},
			{ retryMs: 5, waitMs: 40 },
		);

		await expect(lock("did:plc:a", () => "late")).rejects.toThrow(/timed out/);

		setTimeout(() => {
			held = false;
		}, 10);

		expect(await lock("did:plc:a", () => "ran")).toBe("ran");
	});

	it("releases the lock when the work fails", async () => {
		const release = vi.fn(async () => {});

		const lock = clusterRequestLock({
			advisoryLock: () => ({
				held: true,
				tryAcquire: async () => true,
				release,
				onLost: () => () => {},
			}),
		});

		await expect(
			lock("did:plc:a", () => {
				throw new Error("refresh failed");
			}),
		).rejects.toThrow("refresh failed");

		expect(release).toHaveBeenCalledOnce();
	});
});
