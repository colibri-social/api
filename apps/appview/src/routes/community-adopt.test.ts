import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import {
	CommunityLoader,
	DEFAULT_ROLE_PERMISSIONS,
	ProvisioningRefused,
} from "@colibri-social/community";
import { communitySpaces } from "@colibri-social/lexicons";
import { XrpcError } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Announcer, silentAnnouncer } from "../announce.js";
import type { AppContext } from "../context.js";
import { ActorViews } from "../views/actor.js";
import { CommunityViews } from "../views/community.js";
import type { ServerFrame } from "../ws/events.js";
import {
	announceCommunityCreated,
	handleAdoptCommunity,
	handleCreateCommunity,
} from "./community-provision.js";

const NOW = "2026-08-23T00:00:00.000Z";
const APPVIEW = "did:web:appview.test";
const BYO = "did:plc:broughtmyownxxxxxxxxxxxxxxxxxxx";
const CALLER = "did:plc:callerxxxxxxxxxxxxxxxxxxxxxxx";
const THEIRS = "https://pds.theirs.test";

let database: TestDatabase;
let ctx: AppContext;
let adoptions: Array<{ did: string; pdsEndpoint: string; creator: string }>;
let forgotten: string[];
let hostFor: (did: string) => Promise<string>;
let adopt: (request: { did: string; pdsEndpoint: string; creator: string }) => Promise<unknown>;
let toUser: Array<{ did: string; frame: ServerFrame }>;

const input = {
	did: BYO,
	identifier: "byo.example",
	password: "hunter2",
	name: "Brought My Own",
};

const call = () => {
	return handleAdoptCommunity(ctx, new CommunityViews(ctx, new ActorViews(ctx)), CALLER, input);
};

const provisioned = (did: string) => {
	return {
		did,
		handle: "byo.example",
		spaces: communitySpaces(did),
		ownerRole: "3lkowner000000",
		memberRole: "3lkmembers0000",
		channels: { text: "at://text", voice: "at://voice" },
	};
};

const insertCommunity = async () => {
	const spaces = communitySpaces(BYO);

	await database.db.insert(database.tables.communities).values({
		did: BYO,
		handle: null,
		name: "Already Here",
		description: null,
		managingApp: APPVIEW,
		pictureCid: null,
		bannerCid: null,
		requiresApproval: false,
		linkEmbeds: true,
		labelers: [],
		migratedFrom: null,
		profileSpace: spaces.profile,
		configSpace: spaces.configuration,
		membersSpace: spaces.members,
		moderationSpace: spaces.moderation,
		indexedAt: NOW,
	});
};

const insertCreator = async () => {
	await database.db.insert(database.tables.members).values({
		community: BYO,
		did: CALLER,
		roles: [],
		joinedAt: NOW,
	});
};

const project = async () => {
	await insertCommunity();
	await insertCreator();
};

const announceWith = (onSleep: (count: number) => Promise<void>) => {
	let clock = 0;
	let slept = 0;

	return announceCommunityCreated(
		ctx,
		new CommunityViews(ctx, new ActorViews(ctx)),
		CALLER,
		provisioned(BYO),
		{ name: "Fresh" },
		{
			timeoutMs: 1_000,
			pollMs: 100,
			now: () => clock,
			sleep: async (ms) => {
				clock += ms;
				slept += 1;
				await onSleep(slept);
			},
		},
	);
};

beforeEach(async () => {
	database = await openTestDatabase();
	adoptions = [];
	forgotten = [];
	toUser = [];
	hostFor = async () => THEIRS;

	adopt = async (request) => {
		adoptions.push(request);
		await project();

		return provisioned(request.did);
	};

	const loader = new CommunityLoader({ db: database.db, tables: database.tables });

	const announce: Announcer = {
		...silentAnnouncer,
		toUser: (did, frame) => {
			toUser.push({ did, frame });
		},
	};

	ctx = {
		announce,
		log: { info: () => {} },
		config: { PUBLIC_URL: "https://appview.test", APPVIEW_DID: APPVIEW },
		database,
		loader,
		hosts: { hostFor: (did: string) => hostFor(did) },
		credentials: {
			forget: async (community: string) => {
				forgotten.push(community);
			},
		},
		provisioner: {
			adopt: (request: { did: string; pdsEndpoint: string; creator: string }) => adopt(request),
			create: async () => {
				await project();

				return provisioned(BYO);
			},
		},
		identity: {
			resolveDid: async () => {
				throw new Error("no identity in tests");
			},
		},
	} as unknown as AppContext;
});

afterEach(async () => {
	await database.destroy();
});

describe("community.adopt", () => {
	it("adopts the account on whichever PDS already hosts it", async () => {
		const result = await call();

		expect(adoptions).toEqual([
			{
				did: BYO,
				pdsEndpoint: THEIRS,
				identifier: "byo.example",
				password: "hunter2",
				name: "Brought My Own",
				description: undefined,
				creator: CALLER,
			},
		]);

		expect(result.community.did).toBe(BYO);
		expect(result.community.handle).toBe("byo.example");
		expect(result.community.managingApp).toBe(APPVIEW);
	});

	it("sends the new Space to the creator's other connections", async () => {
		const result = await call();

		expect(toUser).toEqual([
			{
				did: CALLER,
				frame: {
					$type: "social.colibri.beta.sync.defs#communityEvent",
					event: "create",
					community: BYO,
					view: result.community,
				},
			},
		]);

		expect(result.community.viewer.isMember).toBe(true);
	});

	it("sends a Space created on Colibri to the creator's other connections", async () => {
		const result = await handleCreateCommunity(
			ctx,
			new CommunityViews(ctx, new ActorViews(ctx)),
			CALLER,
			{ name: "Fresh" },
		);

		expect(toUser).toEqual([
			{
				did: CALLER,
				frame: {
					$type: "social.colibri.beta.sync.defs#communityEvent",
					event: "create",
					community: BYO,
					view: result.community,
				},
			},
		]);
	});

	it("announces the Space only once its creator is listed as a member", async () => {
		const announcedAt: number[] = [];

		await announceWith(async (count) => {
			announcedAt.push(toUser.length);

			if (count === 1) await insertCommunity();
			if (count === 3) await insertCreator();
		});

		expect(announcedAt).toEqual([0, 0, 0]);
		expect(toUser).toHaveLength(1);
	});

	it("still announces the Space when the creator isn't listed in time", async () => {
		await announceWith(async () => {});

		expect(toUser).toHaveLength(1);
	});

	it("records the offered defaults, so members get no baseline past the default role", async () => {
		await call();

		expect(await ctx.loader.offeredDefaults(BYO)).toEqual([...DEFAULT_ROLE_PERMISSIONS]);
		expect(await ctx.loader.baseline(BYO)).toEqual([]);
	});

	it("refuses a DID that is already a community here, without touching the PDS", async () => {
		await insertCommunity();

		await expect(call()).rejects.toMatchObject({ customErrorName: "AlreadyExists" });
		expect(adoptions).toEqual([]);
	});

	it("reports an unresolvable DID as an upstream failure", async () => {
		hostFor = async () => {
			throw new Error("no PDS in the DID document");
		};

		await expect(call()).rejects.toMatchObject({ customErrorName: "UpstreamFailure" });
		expect(adoptions).toEqual([]);
	});

	it("reports credentials for the wrong account as IdentityMismatch", async () => {
		adopt = async () => {
			throw new ProvisioningRefused("identityMismatch", "those credentials are someone else's");
		};

		await expect(call()).rejects.toMatchObject({ customErrorName: "IdentityMismatch" });
	});

	it("reports a PDS without spaces as SpacesUnsupported", async () => {
		adopt = async () => {
			throw new XrpcError(501, "MethodNotImplemented", "unknown method", "createSpace");
		};

		await expect(call()).rejects.toMatchObject({ customErrorName: "SpacesUnsupported" });
	});

	it("reports a refused password as CredentialsRejected and keeps nothing", async () => {
		adopt = async () => {
			throw new XrpcError(401, "InvalidPassword", "nope", "createSession");
		};

		await expect(call()).rejects.toMatchObject({ customErrorName: "CredentialsRejected" });
		expect(forgotten).toEqual([BYO]);
	});

	it("drops the stored credentials when adoption fails part way through", async () => {
		adopt = async () => {
			throw new XrpcError(500, "UpstreamFailure", "the PDS fell over", "createSpace");
		};

		await expect(call()).rejects.toMatchObject({ customErrorName: "UpstreamFailure" });
		expect(forgotten).toEqual([BYO]);
		expect(toUser).toEqual([]);
	});
});
