import { JoseKey } from "@atproto/oauth-client-node";
import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { HostAuthorizationLost, SecretBox } from "@colibri-social/community";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostOAuth } from "./host-oauth.js";
import { guardedRefreshFetch, HostRefreshPaused, saveThroughSwitch } from "./host-refresh.js";

const DID = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const PDS = "https://pds.example.com";

let database: TestDatabase;

beforeEach(async () => {
	database = await openTestDatabase();
});

afterEach(async () => {
	vi.restoreAllMocks();
	await database.destroy();
});

const json = (body: unknown, status = 200): Response => {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
};

const didDocument = {
	"@context": ["https://www.w3.org/ns/did/v1"],
	id: DID,
	service: [
		{
			id: "#atproto_pds",
			type: "AtprotoPersonalDataServer",
			serviceEndpoint: PDS,
		},
	],
};

const serverMetadata = {
	issuer: PDS,
	authorization_endpoint: `${PDS}/oauth/authorize`,
	token_endpoint: `${PDS}/oauth/token`,
	revocation_endpoint: `${PDS}/oauth/revoke`,
	pushed_authorization_request_endpoint: `${PDS}/oauth/par`,
	require_pushed_authorization_requests: true,
	client_id_metadata_document_supported: true,
	response_types_supported: ["code"],
	grant_types_supported: ["authorization_code", "refresh_token"],
	code_challenge_methods_supported: ["S256"],
	token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
	token_endpoint_auth_signing_alg_values_supported: ["ES256"],
	dpop_signing_alg_values_supported: ["ES256"],
	scopes_supported: ["atproto"],
	authorization_response_iss_parameter_supported: true,
};

const freshTokens = {
	access_token: "new-access",
	refresh_token: "new-refresh",
	token_type: "DPoP",
	scope: "atproto",
	expires_in: 3600,
	sub: DID,
};

const setUp = async (options: { mayRefresh?: () => Promise<boolean>; token?: () => Response }) => {
	const key = await JoseKey.generate(["ES256"], "host-test");
	const dpopKey = await JoseKey.generate(["ES256"]);
	const secrets = await SecretBox.fromBase64(SecretBox.generateKeyBase64());
	const table = database.tables.hostOauthSessions;
	const warn = vi.fn();
	const sent: string[] = [];

	const send: typeof fetch = async (input) => {
		const url = input instanceof Request ? input.url : String(input);

		sent.push(url);

		if (url.includes("plc.directory")) return json(didDocument);

		if (url.endsWith("/oauth-protected-resource")) {
			return json({ resource: PDS, authorization_servers: [PDS] });
		}

		if (url.endsWith("/oauth-authorization-server")) return json(serverMetadata);
		if (url.endsWith("/oauth/token")) return options.token?.() ?? json(freshTokens);

		return json({});
	};

	const oauth = await HostOAuth.create({
		database,
		secrets,
		publicUrl: "https://spaces-api.colibri.test",
		privateKey: JSON.stringify(key.privateJwk),
		keyId: "host-test",
		plcUrl: "https://plc.directory",
		handleOf: async (did) => did,
		onLost: () => {},
		mayRefresh: options.mayRefresh ?? (async () => true),
		log: { warn },
		fetch: send,
	});

	const sealed = await secrets.seal(
		JSON.stringify({
			dpopJwk: dpopKey.privateJwk,
			authMethod: { method: "private_key_jwt", kid: "host-test" },
			tokenSet: {
				iss: PDS,
				sub: DID,
				aud: PDS,
				scope: "atproto",
				access_token: "old-access",
				refresh_token: "old-refresh",
				token_type: "DPoP",
				expires_at: new Date(Date.now() - 60_000).toISOString(),
			},
		}),
	);

	await database.primary.insert(table).values({
		sub: DID,
		...sealed,
		updatedAt: new Date().toISOString(),
	});

	const storedRefreshToken = async (): Promise<string | null> => {
		const [row] = await database.primary.select().from(table).where(eq(table.sub, DID));

		if (!row) return null;

		return JSON.parse(await secrets.open(row)).tokenSet.refresh_token;
	};

	const count = (path: string): number => {
		return sent.filter((url) => url.endsWith(path)).length;
	};

	return { oauth, warn, count, storedRefreshToken };
};

const failWrites = (times: number, code: string) => {
	const insert = database.primary.insert.bind(database.primary);
	let left = times;

	return vi.spyOn(database.primary, "insert").mockImplementation((table) => {
		if (left > 0) {
			left -= 1;

			throw new Error("Failed query", {
				cause: Object.assign(new Error("refused"), { code }),
			});
		}

		return insert(table);
	});
};

describe("refreshing a host session", () => {
	it("keeps the session and sends nothing while the primary is unconfirmed", async () => {
		const { oauth, warn, count, storedRefreshToken } = await setUp({
			mayRefresh: async () => false,
		});

		const failure = await oauth.open(DID).catch((error: unknown) => error);

		expect(failure).not.toBeInstanceOf(HostAuthorizationLost);
		expect((failure as Error).cause).toBeInstanceOf(HostRefreshPaused);
		expect(count("/oauth/token")).toBe(0);
		expect(await storedRefreshToken()).toBe("old-refresh");
		expect(warn).not.toHaveBeenCalled();
	});

	it("stores the new token once the primary is confirmed", async () => {
		const { oauth, count, storedRefreshToken } = await setUp({});

		await oauth.open(DID);

		expect(count("/oauth/token")).toBe(1);
		expect(await storedRefreshToken()).toBe("new-refresh");
	});

	it.each(["25006", "57P03"])(
		"saves the new token after the database fails with %s",
		async (code) => {
			const { oauth, count, storedRefreshToken } = await setUp({});

			failWrites(2, code);
			await oauth.open(DID);

			expect(count("/oauth/token")).toBe(1);
			expect(count("/oauth/revoke")).toBe(0);
			expect(await storedRefreshToken()).toBe("new-refresh");
		},
	);

	it("logs why the PDS ended the session", async () => {
		const { oauth, warn, storedRefreshToken } = await setUp({
			token: () =>
				json({ error: "invalid_grant", error_description: "Refresh token replayed" }, 400),
		});

		await expect(oauth.open(DID)).rejects.toBeInstanceOf(HostAuthorizationLost);

		expect(await storedRefreshToken()).toBeNull();

		expect(warn).toHaveBeenCalledWith(
			{
				community: DID,
				err: expect.objectContaining({ message: "Refresh token replayed" }),
			},
			"hostOAuth.sessionLost",
		);
	});
});

describe("guardedRefreshFetch", () => {
	it("hands every other request through unchanged", async () => {
		const send = vi.fn(async () => new Response());
		const mayRefresh = vi.fn(async () => false);
		const guarded = guardedRefreshFetch(mayRefresh, send);
		const init = { redirect: "error" as const };

		await guarded("https://pds.example.com/a", init);

		expect(send).toHaveBeenCalledWith("https://pds.example.com/a", init);
		expect(mayRefresh).not.toHaveBeenCalled();
	});
});

describe("saveThroughSwitch", () => {
	it("gives up at the deadline and throws other errors at once", async () => {
		const switching = vi.fn(async () => {
			throw Object.assign(new Error("read-only"), { code: "25006" });
		});

		const broken = vi.fn(async () => {
			throw new Error("broken");
		});

		await expect(saveThroughSwitch(switching, { retryMs: 5, waitMs: 20 })).rejects.toThrow(
			"read-only",
		);

		await expect(saveThroughSwitch(broken)).rejects.toThrow("broken");

		expect(switching.mock.calls.length).toBeGreaterThan(1);
		expect(broken).toHaveBeenCalledOnce();
	});
});
