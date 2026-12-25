import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import {
	CommunityCredentialError,
	type CredentialRecord,
	type HandOverResult,
	type RateLimitKeyView,
} from "@colibri-social/community";
import { IdentityResolutionError, MissingKemKeyError } from "@colibri-social/identity";
import { communitySpaces, social } from "@colibri-social/lexicons";
import { XrpcError } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "../context.js";
import type { ServerFrame } from "../ws/events.js";
import { handleHandOverHost } from "./hand-over.js";
import { finishSignIn } from "./host-sign-in.js";
import { handleAuthorizeHost, handleGetHostAuthorization, handleGetHosting } from "./hosting.js";
import { appReturnLink } from "./hosting-access.js";

const OURS = "https://pds.ours.test";
const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
const OWNER = "did:plc:ownerxxxxxxxxxxxxxxxxxxxxxxxx";
const STRANGER = "did:plc:strangerxxxxxxxxxxxxxxxxxxxxx";
const BYO = "did:plc:broughtmyownxxxxxxxxxxxxxxxxxxx";

let database: TestDatabase;
let ctx: AppContext;
let record: CredentialRecord | null;
let authorized: Array<{ identifier: string; request: string }>;
let handOver: () => Promise<HandOverResult>;
let communities: Set<string>;
let revoked: string[];
let storedOAuth: Array<{ community: string; connectedBy: string; pdsEndpoint: string }>;
let known: Set<string>;
let withoutKem: Set<string>;
let unresolvable: Set<string>;
let movedAt: string | null;
let hostChecks: number;
let rateLimitKey: RateLimitKeyView | null;

const storedInput = async (request: string) => {
	const table = database.tables.hostAuthorizations;

	const [row] = await database.db
		.select({ input: table.input })
		.from(table)
		.where(eq(table.id, request))
		.limit(1);

	return row?.input ?? null;
};

const errorOf = async (run: () => Promise<unknown>) => {
	return run().then(
		() => {
			throw new Error("expected a failure");
		},
		(error: { error?: string; customErrorName?: string }) => error.customErrorName ?? error.error,
	);
};

const build = (options: { oauth?: boolean } = {}) => {
	ctx = {
		database,
		pds: { service: OURS },
		config: {},
		sync: { wake: () => {} },
		log: { warn: () => {}, info: () => {} },
		hostOAuth:
			options.oauth === false
				? null
				: {
						revoke: async (did: string) => {
							revoked.push(did);
						},
						authorize: async (identifier: string, request: string) => {
							authorized.push({ identifier, request });

							return new URL(`https://auth.test/authorize?request=${request}`);
						},
					},
		identity: {
			resolveHandle: async (handle: string) => {
				if (handle === "nightowls.example.com") return BYO;

				throw new Error("unknown handle");
			},
			kemKeyFor: async (did: string) => {
				if (unresolvable.has(did)) throw new IdentityResolutionError(did, "offline");
				if (withoutKem.has(did)) throw new MissingKemKeyError(did);

				return "did:key:zDnaekem";
			},
		},
		loader: {
			community: async (did: string) => (communities.has(did) ? { did } : null),
			authz: async (community: string, actor: string) => ({
				actor,
				community,
				isOwner: false,
				isBanned: false,
				member: null,
				roles: actor === OWNER ? [{ protected: true, position: 0 }] : [],
			}),
		},
		rateLimitKeys: {
			view: async () => rateLimitKey,
		},
		credentials: {
			describe: async () => record,
			has: async (did: string) => known.has(did),
			storeOAuth: async (credentials: {
				community: string;
				connectedBy: string;
				pdsEndpoint: string;
			}) => {
				storedOAuth.push(credentials);
			},
			handOver: () => handOver(),
			hostChanged: async () => {
				hostChecks += 1;

				if (!record || !movedAt) return false;

				record = { ...record, handOver: null, needsReauthAt: movedAt };

				return true;
			},
		},
	} as unknown as AppContext;
};

beforeEach(async () => {
	database = await openTestDatabase();
	record = null;
	authorized = [];
	revoked = [];
	storedOAuth = [];
	known = new Set();
	withoutKem = new Set();
	unresolvable = new Set();
	movedAt = null;
	hostChecks = 0;
	rateLimitKey = null;
	communities = new Set([COMMUNITY]);

	handOver = async () => ({
		password: "fresh-password",
		identifier: "night-owls.ours.test",
		expiresAt: "2026-10-23T11:00:00.000Z",
	});

	build();
});

afterEach(async () => {
	await database.destroy();
});

describe("authorizeHost", () => {
	it("starts a sign-in for a new community and remembers who asked", async () => {
		const result = await handleAuthorizeHost(ctx, OWNER, {
			identifier: "nightowls.example.com",
			intent: "adopt",
			name: "Night Owls",
		});

		expect(authorized).toEqual([{ identifier: BYO, request: result.request }]);
		expect(result.authorizeUrl).toContain(result.request);

		await expect(handleGetHostAuthorization(ctx, OWNER, result.request)).resolves.toEqual({
			status: "pending",
		});
	});

	it("is unavailable without a host sign-in key", async () => {
		build({ oauth: false });

		await expect(
			errorOf(() =>
				handleAuthorizeHost(ctx, OWNER, {
					identifier: "nightowls.example.com",
					intent: "adopt",
					name: "Night Owls",
				}),
			),
		).resolves.toBe("HostSignInUnavailable");
	});

	it("refuses an account that is already a community here", async () => {
		communities.add(BYO);

		await expect(
			errorOf(() =>
				handleAuthorizeHost(ctx, OWNER, {
					identifier: "nightowls.example.com",
					intent: "adopt",
					name: "Night Owls",
				}),
			),
		).resolves.toBe("AlreadyExists");

		expect(authorized).toEqual([]);
	});

	it("refuses the caller's own account as the host", async () => {
		await expect(
			errorOf(() =>
				handleAuthorizeHost(ctx, BYO, {
					identifier: "nightowls.example.com",
					intent: "adopt",
					name: "Night Owls",
				}),
			),
		).resolves.toBe("HostIsSignedInAccount");

		expect(authorized).toEqual([]);
	});

	it("only lets administrators reconnect a community", async () => {
		await expect(
			errorOf(() =>
				handleAuthorizeHost(ctx, STRANGER, {
					identifier: COMMUNITY,
					intent: "reconnect",
					community: COMMUNITY,
				}),
			),
		).resolves.toBe("Forbidden");

		const result = await handleAuthorizeHost(ctx, OWNER, {
			identifier: COMMUNITY,
			intent: "reconnect",
			community: COMMUNITY,
		});

		expect(authorized).toEqual([{ identifier: COMMUNITY, request: result.request }]);
	});

	it("remembers the app link to return to", async () => {
		const adopt = await handleAuthorizeHost(ctx, OWNER, {
			identifier: "nightowls.example.com",
			intent: "adopt",
			name: "Night Owls",
			returnTo: "social.colibri.spaces:/host",
		});

		const reconnect = await handleAuthorizeHost(ctx, OWNER, {
			identifier: COMMUNITY,
			intent: "reconnect",
			community: COMMUNITY,
			returnTo: "social.colibri:/host",
		});

		expect(await storedInput(adopt.request)).toEqual({
			name: "Night Owls",
			returnTo: "social.colibri.spaces:/host",
		});

		expect(await storedInput(reconnect.request)).toEqual({
			returnTo: "social.colibri:/host",
		});
	});

	it("accepts the app return links as input", () => {
		const input = social.colibri.beta.community.authorizeHost.$input.schema;

		for (const returnTo of ["social.colibri:/host", "social.colibri.spaces:/host"]) {
			const result = input.safeParse({
				identifier: COMMUNITY,
				intent: "reconnect",
				community: COMMUNITY,
				returnTo,
			});

			expect(result.success).toBe(true);
		}
	});

	it("ignores a return link outside the app", async () => {
		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: COMMUNITY,
			intent: "reconnect",
			community: COMMUNITY,
			returnTo: "https://evil.example.com/host",
		});

		expect(await storedInput(request)).toBeNull();
	});
});

describe("appReturnLink", () => {
	it("accepts the host return link of both app schemes", () => {
		expect(appReturnLink("social.colibri:/host")).toBe("social.colibri:/host");
		expect(appReturnLink("social.colibri.spaces:/host")).toBe("social.colibri.spaces:/host");
	});

	it("drops query parameters the client sent", () => {
		expect(appReturnLink("social.colibri:/host?hostStatus=done")).toBe("social.colibri:/host");
	});

	it("refuses other schemes, hosts and paths", () => {
		expect(appReturnLink("https://colibri.social/host")).toBeUndefined();
		expect(appReturnLink("javascript:/host")).toBeUndefined();
		expect(appReturnLink("social.colibri://evil/host")).toBeUndefined();
		expect(appReturnLink("social.colibri:/invite/abc")).toBeUndefined();
		expect(appReturnLink("not a url")).toBeUndefined();
		expect(appReturnLink(undefined)).toBeUndefined();
	});
});

describe("getHostAuthorization", () => {
	it("hides another user's sign-in", async () => {
		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: "nightowls.example.com",
			intent: "adopt",
			name: "Night Owls",
		});

		await expect(errorOf(() => handleGetHostAuthorization(ctx, STRANGER, request))).resolves.toBe(
			"RequestNotFound",
		);
	});

	it("reports which account the user signed in as by mistake", async () => {
		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: "nightowls.example.com",
			intent: "adopt",
			name: "Night Owls",
		});

		await database.db
			.update(database.tables.hostAuthorizations)
			.set({ status: "failed", failure: "wrongAccount:alex.example.com" });

		await expect(handleGetHostAuthorization(ctx, OWNER, request)).resolves.toEqual({
			status: "failed",
			failure: "wrongAccount",
			signedInAs: "alex.example.com",
		});
	});
});

describe("getHosting", () => {
	it("describes a community Colibri hosts", async () => {
		record = {
			community: COMMUNITY,
			pdsEndpoint: OURS,
			identifier: "night-owls.ours.test",
			source: "provisioned",
			connectedBy: null,
			needsReauthAt: null,
			handOver: { handedOverBy: OWNER, expiresAt: "2026-10-23T11:00:00.000Z" },
			createdAt: "2026-10-01T00:00:00.000Z",
		};

		const { hosting } = await handleGetHosting(ctx, OWNER, COMMUNITY);

		expect(hosting).toMatchObject({
			kind: "colibri",
			account: "night-owls.ours.test",
			server: OURS,
			needsSignIn: false,
			handOverExpiresAt: "2026-10-23T11:00:00.000Z",
		});
	});

	it("shows the rate limit key of a Space on its own account", async () => {
		record = {
			community: COMMUNITY,
			pdsEndpoint: "https://pds.nightowls.example.com",
			identifier: "nightowls.example.com",
			source: "oauth",
			connectedBy: OWNER,
			needsReauthAt: null,
			handOver: null,
			createdAt: "2026-10-01T00:00:00.000Z",
		};

		rateLimitKey = {
			status: "rejected",
			setBy: OWNER,
			setAt: "2026-12-05T12:00:00.000Z",
			rejectedAt: "2026-12-06T08:00:00.000Z",
		};

		const { hosting } = await handleGetHosting(ctx, OWNER, COMMUNITY);

		expect(hosting.rateLimitKey).toEqual({
			status: "rejected",
			setBy: OWNER,
			setAt: "2026-12-05T12:00:00.000Z",
			rejectedAt: "2026-12-06T08:00:00.000Z",
		});
	});

	it("asks for a sign-in once a handed-over Space has moved", async () => {
		record = {
			community: COMMUNITY,
			pdsEndpoint: OURS,
			identifier: "night-owls.ours.test",
			source: "provisioned",
			connectedBy: null,
			needsReauthAt: null,
			handOver: { handedOverBy: OWNER, expiresAt: "2026-10-23T11:00:00.000Z" },
			createdAt: "2026-10-01T00:00:00.000Z",
		};

		movedAt = "2026-10-23T10:20:00.000Z";

		const { hosting } = await handleGetHosting(ctx, OWNER, COMMUNITY);

		expect(hostChecks).toBe(1);
		expect(hosting.handOverExpiresAt).toBeUndefined();

		expect(hosting).toMatchObject({
			needsSignIn: true,
			needsSignInSince: "2026-10-23T10:20:00.000Z",
		});
	});

	it("doesn't look up the identity without a hand-over", async () => {
		record = {
			community: COMMUNITY,
			pdsEndpoint: OURS,
			identifier: "night-owls.ours.test",
			source: "provisioned",
			connectedBy: null,
			needsReauthAt: null,
			handOver: null,
			createdAt: "2026-10-01T00:00:00.000Z",
		};

		await handleGetHosting(ctx, OWNER, COMMUNITY);

		expect(hostChecks).toBe(0);
	});

	it("describes a community on its owner's account that needs a sign-in", async () => {
		record = {
			community: COMMUNITY,
			pdsEndpoint: "https://pds.example.com",
			identifier: "nightowls.example.com",
			source: "oauth",
			connectedBy: OWNER,
			needsReauthAt: "2026-10-21T00:00:00.000Z",
			handOver: null,
			createdAt: "2026-10-01T00:00:00.000Z",
		};

		const { hosting } = await handleGetHosting(ctx, OWNER, COMMUNITY);

		expect(hosting).toMatchObject({
			kind: "own",
			connectedBy: OWNER,
			needsSignIn: true,
			needsSignInSince: "2026-10-21T00:00:00.000Z",
		});
	});

	it("is only for administrators", async () => {
		await expect(errorOf(() => handleGetHosting(ctx, STRANGER, COMMUNITY))).resolves.toBe(
			"Forbidden",
		);
	});
});

describe("handOverHost", () => {
	it("returns the new password and when it stops working", async () => {
		await expect(
			handleHandOverHost(ctx, OWNER, { community: COMMUNITY, email: "lou@example.com" }),
		).resolves.toEqual({
			identifier: "night-owls.ours.test",
			password: "fresh-password",
			expiresAt: "2026-10-23T11:00:00.000Z",
		});
	});

	it("rejects an email that can't receive codes", async () => {
		await expect(
			errorOf(() => handleHandOverHost(ctx, OWNER, { community: COMMUNITY, email: "lou" })),
		).resolves.toBe("InvalidRequest");
	});

	it("reports an account that can't be handed over", async () => {
		handOver = async () => {
			throw new CommunityCredentialError(COMMUNITY, "handOverUnavailable", "moved");
		};

		await expect(
			errorOf(() =>
				handleHandOverHost(ctx, OWNER, { community: COMMUNITY, email: "lou@example.com" }),
			),
		).resolves.toBe("HandOverUnavailable");
	});

	it("is only for administrators", async () => {
		await expect(
			errorOf(() =>
				handleHandOverHost(ctx, STRANGER, { community: COMMUNITY, email: "lou@example.com" }),
			),
		).resolves.toBe("Forbidden");
	});
});

let listFilters: unknown[] = [];
let listFailure: Error | null = null;

const signInAs = (did: string, handle: string, request: string) => {
	const listSpaces = async (_session: unknown, filter: unknown) => {
		listFilters.push(filter);

		if (listFailure) throw listFailure;

		return { spaces: [] };
	};

	return {
		request,
		session: { did },
		host: {
			pds: { service: "https://pds.example.com", listSpaces },
			session: { did, handle },
		},
	} as never;
};

describe("finishing a sign-in", () => {
	beforeEach(() => {
		listFilters = [];
		listFailure = null;
	});

	it("refuses a different account and lets go of its session", async () => {
		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: "nightowls.example.com",
			intent: "adopt",
			name: "Night Owls",
		});

		await expect(
			finishSignIn(ctx, signInAs(STRANGER, "alex.example.com", request)),
		).resolves.toEqual({ id: request, failure: "wrongAccount" });

		expect(revoked).toEqual([STRANGER]);

		await expect(handleGetHostAuthorization(ctx, OWNER, request)).resolves.toMatchObject({
			status: "failed",
			signedInAs: "alex.example.com",
		});
	});

	it("keeps the session of a wrong account that runs another community here", async () => {
		known.add(STRANGER);

		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: "nightowls.example.com",
			intent: "adopt",
			name: "Night Owls",
		});

		await finishSignIn(ctx, signInAs(STRANGER, "alex.example.com", request));

		expect(revoked).toEqual([]);
	});

	it("sends an adopted Space to the creator's other connections", async () => {
		const sent: Array<{ did: string; frame: ServerFrame }> = [];

		ctx = {
			...ctx,
			config: { PUBLIC_URL: "https://appview.test", APPVIEW_DID: "did:web:appview.test" },
			announce: {
				toUser: (did: string, frame: ServerFrame) => {
					sent.push({ did, frame });
				},
			},
			provisioner: {
				adoptAuthorized: async (_host: unknown, request: { did: string }) => {
					communities.add(request.did);

					await database.db.insert(database.tables.members).values({
						community: request.did,
						did: OWNER,
						roles: [],
						joinedAt: new Date().toISOString(),
					});

					return {
						did: request.did,
						handle: "nightowls.example.com",
						spaces: communitySpaces(request.did),
						ownerRole: "3lkowner000000",
						memberRole: "3lkmembers0000",
						channels: { text: "at://text", voice: "at://voice" },
					};
				},
			},
		} as unknown as AppContext;

		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: "nightowls.example.com",
			intent: "adopt",
			name: "Night Owls",
		});

		await expect(
			finishSignIn(ctx, signInAs(BYO, "nightowls.example.com", request)),
		).resolves.toEqual({ id: request, failure: undefined });

		expect(sent).toMatchObject([
			{
				did: OWNER,
				frame: {
					$type: "social.colibri.beta.sync.defs#communityEvent",
					event: "create",
					community: BYO,
					view: { did: BYO, name: "Night Owls", viewer: { isMember: true } },
				},
			},
		]);
	});

	it("reconnects a community through the new sign-in", async () => {
		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: COMMUNITY,
			intent: "reconnect",
			community: COMMUNITY,
		});

		await expect(
			finishSignIn(ctx, signInAs(COMMUNITY, "nightowls.example.com", request)),
		).resolves.toEqual({ id: request, failure: undefined });

		expect(listFilters).toEqual([
			{ spaceDid: COMMUNITY, spaceType: "social.colibri.beta.community.profile" },
		]);

		expect(storedOAuth).toEqual([
			{
				community: COMMUNITY,
				pdsEndpoint: "https://pds.example.com",
				identifier: "nightowls.example.com",
				connectedBy: OWNER,
			},
		]);

		await expect(handleGetHostAuthorization(ctx, OWNER, request)).resolves.toEqual({
			status: "done",
			community: COMMUNITY,
		});
	});

	it("reports an account without a KEM key as unsupported before calling its PDS", async () => {
		withoutKem.add(COMMUNITY);

		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: COMMUNITY,
			intent: "reconnect",
			community: COMMUNITY,
		});

		await expect(
			finishSignIn(ctx, signInAs(COMMUNITY, "nightowls.example.com", request)),
		).resolves.toEqual({ id: request, failure: "spacesUnsupported" });

		expect(listFilters).toEqual([]);
		expect(storedOAuth).toEqual([]);
	});

	it("fails without calling the PDS when the account's identity can't be resolved", async () => {
		unresolvable.add(COMMUNITY);

		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: COMMUNITY,
			intent: "reconnect",
			community: COMMUNITY,
		});

		await expect(
			finishSignIn(ctx, signInAs(COMMUNITY, "nightowls.example.com", request)),
		).resolves.toEqual({ id: request, failure: "failed" });

		expect(listFilters).toEqual([]);
	});

	it("reports an account with a KEM key on a PDS missing space methods as unsupported", async () => {
		listFailure = new XrpcError(
			501,
			"MethodNotImplemented",
			"Method Not Implemented",
			"com.atproto.space.listSpaces",
		);

		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: COMMUNITY,
			intent: "reconnect",
			community: COMMUNITY,
		});

		await expect(
			finishSignIn(ctx, signInAs(COMMUNITY, "nightowls.example.com", request)),
		).resolves.toEqual({ id: request, failure: "spacesUnsupported" });

		expect(listFilters).toHaveLength(1);
	});

	it.each([
		new XrpcError(
			403,
			"InsufficientScope",
			"Token scope does not permit calling com.atproto.space.listSpaces on did:web:api.blacksky.community#bsky_appview",
			"com.atproto.space.listSpaces",
		),
		new XrpcError(
			403,
			"Forbidden",
			'Missing required scope "rpc:com.atproto.space.listSpaces?aud=did:web:api.bsky.app%23bsky_appview"',
			"com.atproto.space.listSpaces",
		),
	])("reports a PDS that forwards space calls to its AppView as unsupported", async (error) => {
		listFailure = error;

		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: COMMUNITY,
			intent: "reconnect",
			community: COMMUNITY,
		});

		await expect(
			finishSignIn(ctx, signInAs(COMMUNITY, "nightowls.example.com", request)),
		).resolves.toEqual({ id: request, failure: "spacesUnsupported" });

		expect(storedOAuth).toEqual([]);
	});
});
