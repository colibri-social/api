import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { ProvisioningRefused, spaceRegistry } from "@colibri-social/community";
import { SERVICE_FRAGMENTS, serviceId } from "@colibri-social/identity";
import { communitySpaces } from "@colibri-social/lexicons";
import { XrpcError } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "../context.js";
import { finishSignIn } from "./host-sign-in.js";
import { handleAuthorizeHost } from "./hosting.js";

const OWNER = "did:plc:ownerxxxxxxxxxxxxxxxxxxxxxxxx";
const STRANGER = "did:plc:strangerxxxxxxxxxxxxxxxxxxxxx";
const BYO = "did:plc:broughtmyownxxxxxxxxxxxxxxxxxxx";
const REQUEST = "5f0c7c3e-0000-4000-8000-000000000001";
const CHANNEL = `at:space/${BYO}/social.colibri.beta.channel.text/3lkchannel0000`;
const APPVIEW_DID = "did:web:appview.test";
const OUR_APP = serviceId(APPVIEW_DID, SERVICE_FRAGMENTS.appview);
const OTHER_APP = serviceId("did:web:elsewhere.test", SERVICE_FRAGMENTS.appview);

let database: TestDatabase;
let deletedSpaces: string[];
let deletedRecords: string[];
let forgotten: string[];
let failSpaceDeletes: boolean;
let stored: Set<string>;
let onHost: Map<string, string>;

const adoptFailingWith = (error: Error) => {
	const spaces = spaceRegistry({ database });

	return {
		database,
		config: {},
		spaces,
		log: { warn: () => {}, info: () => {} },
		identity: { kemKeyFor: async () => "did:key:zDnaekem" },
		loader: { community: async () => null },
		credentials: {
			has: async (did: string) => stored.has(did),
			forget: async (did: string) => {
				forgotten.push(did);
			},
		},
		provisioner: {
			adoptAuthorized: async () => {
				for (const uri of [communitySpaces(BYO).members, CHANNEL]) {
					await spaces.register({
						uri,
						community: BYO,
						host: "https://pds.example.com",
					});
				}

				throw error;
			},
		},
	} as unknown as AppContext;
};

const signIn = () => {
	return {
		request: REQUEST,
		session: { did: BYO },
		host: {
			pds: {
				service: "https://pds.example.com",
				deleteSpace: async (_session: unknown, space: string) => {
					if (failSpaceDeletes) throw new XrpcError(401, "InvalidToken", "gone", "x");

					deletedSpaces.push(space);
				},
				listSpaces: async (_session: unknown, filter: { spaceType: string }) => ({
					spaces: [...onHost.keys()]
						.filter((space) => space.includes(`/${filter.spaceType}/`))
						.map((space) => ({ space })),
				}),
				getSpace: async (_session: unknown, space: string) => {
					const managingApp = onHost.get(space);

					if (!managingApp) throw new XrpcError(404, "SpaceNotFound", "no space", "x");

					return {
						space,
						policy: { $type: "com.atproto.managedspace.policy", managingApp },
					};
				},
				deleteRepoRecord: async (_session: unknown, params: { collection: string }) => {
					deletedRecords.push(params.collection);
				},
			},
			session: { did: BYO, handle: "nightowls.example.com" },
		},
	} as never;
};

const registered = async () => {
	const table = database.tables.spaces;

	const rows = await database.db
		.select({ uri: table.uri })
		.from(table)
		.where(eq(table.community, BYO));

	return rows.map((row) => row.uri);
};

beforeEach(async () => {
	database = await openTestDatabase();
	deletedSpaces = [];
	deletedRecords = [];
	forgotten = [];
	failSpaceDeletes = false;
	stored = new Set();
	onHost = new Map();

	const now = new Date().toISOString();

	await database.db.insert(database.tables.hostAuthorizations).values({
		id: REQUEST,
		actor: OWNER,
		intent: "adopt",
		identifier: "nightowls.example.com",
		community: BYO,
		input: { name: "Night Owls" },
		status: "pending",
		failure: null,
		result: null,
		createdAt: now,
		updatedAt: now,
	});
});

afterEach(async () => {
	await database.destroy();
});

describe("a failed adoption", () => {
	it("removes the spaces it created and lets go of the account", async () => {
		const ctx = adoptFailingWith(
			new XrpcError(401, "InvalidToken", "Invalid DPoP key binding", "x"),
		);

		await expect(finishSignIn(ctx, signIn())).resolves.toEqual({
			id: REQUEST,
			failure: "failed",
		});

		expect(deletedSpaces).toEqual(
			expect.arrayContaining([...Object.values(communitySpaces(BYO)), CHANNEL]),
		);

		expect(deletedRecords).toEqual(["social.colibri.beta.community.host"]);
		expect(await registered()).toEqual([]);
		expect(forgotten).toEqual([BYO]);
	});

	it("still clears what Colibri stored when the account's server can't be reached", async () => {
		failSpaceDeletes = true;

		const ctx = adoptFailingWith(new Error("socket hang up"));

		await finishSignIn(ctx, signIn());

		expect(await registered()).toEqual([]);
		expect(forgotten).toEqual([BYO]);
	});

	it("leaves an account that already runs a Space alone", async () => {
		const ctx = adoptFailingWith(
			new ProvisioningRefused("alreadyASpaceCommunity", "already a community"),
		);

		await expect(finishSignIn(ctx, signIn())).resolves.toEqual({
			id: REQUEST,
			failure: "alreadyHosts",
		});

		expect(deletedSpaces).toEqual([]);
		expect(forgotten).toEqual([]);
		expect(await registered()).toHaveLength(2);
	});
});

const settleRequest = async (status: "failed" | "done") => {
	const table = database.tables.hostAuthorizations;

	await database.db.update(table).set({ status }).where(eq(table.id, REQUEST));
};

const leftOver = (adopted: string[]) => {
	const spaces = spaceRegistry({ database });

	return {
		...adoptFailingWith(new Error("unused")),
		config: { APPVIEW_DID },
		identity: {
			kemKeyFor: async () => "did:key:zDnaekem",
			resolveHandle: async () => BYO,
		},
		hostOAuth: {
			authorize: async () => new URL("https://auth.test/authorize"),
		},
		loader: {
			community: async (did: string) => ((await registered()).length > 0 ? { did } : null),
		},
		announce: { toUser: () => {} },
		provisioner: {
			adoptAuthorized: async (_host: unknown, request: { did: string }) => {
				adopted.push(request.did);

				await spaces.register({
					uri: communitySpaces(BYO).profile,
					community: BYO,
					host: "https://pds.example.com",
				});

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
};

const leaveSpaceBehind = async () => {
	await spaceRegistry({ database }).register({
		uri: communitySpaces(BYO).members,
		community: BYO,
		host: "https://pds.example.com",
	});
};

describe("an abandoned adoption", () => {
	beforeEach(async () => {
		await settleRequest("failed");
		await leaveSpaceBehind();
	});

	it("lets the person who started it try again", async () => {
		const ctx = leftOver([]);

		await expect(
			handleAuthorizeHost(ctx, OWNER, {
				identifier: "nightowls.example.com",
				intent: "adopt",
				name: "Night Owls",
			}),
		).resolves.toMatchObject({ authorizeUrl: "https://auth.test/authorize" });
	});

	it("stays closed to anyone else", async () => {
		const ctx = leftOver([]);

		await expect(
			handleAuthorizeHost(ctx, STRANGER, {
				identifier: "nightowls.example.com",
				intent: "adopt",
				name: "Night Owls",
			}),
		).rejects.toMatchObject({ customErrorName: "AlreadyExists" });
	});

	it("stays closed once Colibri holds the account's credentials", async () => {
		stored.add(BYO);

		const ctx = leftOver([]);

		await expect(
			handleAuthorizeHost(ctx, OWNER, {
				identifier: "nightowls.example.com",
				intent: "adopt",
				name: "Night Owls",
			}),
		).rejects.toMatchObject({ customErrorName: "AlreadyExists" });
	});

	it("leaves spaces another AppView manages alone", async () => {
		onHost.set(communitySpaces(BYO).members, OTHER_APP);

		const adopted: string[] = [];
		const ctx = leftOver(adopted);

		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: "nightowls.example.com",
			intent: "adopt",
			name: "Night Owls",
		});

		await expect(finishSignIn(ctx, { ...(signIn() as object), request } as never)).resolves.toEqual(
			{ id: request, failure: "alreadyHosts" },
		);

		expect(deletedSpaces).toEqual([]);
		expect(adopted).toEqual([]);
		expect(await registered()).toEqual([communitySpaces(BYO).members]);
	});

	it("clears what the failed attempt left and sets the Space up again", async () => {
		onHost.set(communitySpaces(BYO).members, OUR_APP);

		const adopted: string[] = [];
		const ctx = leftOver(adopted);

		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: "nightowls.example.com",
			intent: "adopt",
			name: "Night Owls",
		});

		await expect(finishSignIn(ctx, { ...(signIn() as object), request } as never)).resolves.toEqual(
			{ id: request, failure: undefined },
		);

		expect(deletedSpaces).toContain(communitySpaces(BYO).members);
		expect(adopted).toEqual([BYO]);
		expect(await registered()).toEqual([communitySpaces(BYO).profile]);
	});
});
