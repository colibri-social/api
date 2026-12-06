import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { communitySpaces, SPACE_TYPES } from "@colibri-social/lexicons";
import { type PdsAdmin, type PdsClient, type PdsSession, XrpcError } from "@colibri-social/space";
import { beforeEach, describe, expect, it } from "vitest";
import type { CommunityCredentials, StoredCredentials } from "./credentials.js";
import { DEFAULT_ROLE_PERMISSIONS } from "./heal.js";
import { CommunityProvisioner, ProvisioningRefused } from "./provisioning.js";
import type { SpaceRegistry } from "./spaces.js";

const APPVIEW = "did:web:appview.test";
const APPVIEW_SERVICE = `${APPVIEW}#colibri_appview`;
const OURS = "https://pds.ours.test";
const THEIRS = "https://pds.theirs.test";
const COMMUNITY = "did:plc:brought-my-own";
const CREATOR = "did:plc:creator";

type Write = {
	service: string;
	space: string;
	collection: string;
	record: Record<string, unknown>;
};

const PUBLIC_REPO = "public repo";

let writes: Write[];

let createdSpaces: Array<{
	service: string;
	spaceType: string;
	skey: string;
	policy: unknown;
}>;

let stored: StoredCredentials[];
let forgotten: string[];
let existingSpaces: string[];
let unlistedSpaces: string[];
let listFilters: Array<{ spaceDid: string; spaceType: string }>;
let deletedSpaces: string[];
let sessionDid: string;
let registered: Array<{ uri: string; community: string | null; host: string }>;
let forgottenSpaces: string[];

const fakeClient = (service: string): PdsClient => {
	return {
		service,
		login: async () => ({ did: sessionDid, handle: "byo.example" }) as unknown as PdsSession,
		listSpaces: async (_session: PdsSession, filter: { spaceDid: string; spaceType: string }) => {
			listFilters.push(filter);

			const prefix = `at:space/${filter.spaceDid}/${filter.spaceType}/`;
			const matching = existingSpaces.filter((space) => space.startsWith(prefix));

			return { spaces: matching.map((space) => ({ space })) };
		},
		createSpace: async (
			_session: PdsSession,
			params: { spaceType: string; skey: string; policy: unknown },
		) => {
			const space = `at:space/${COMMUNITY}/${params.spaceType}/${params.skey}`;

			if (unlistedSpaces.includes(space)) {
				throw new XrpcError(
					400,
					"InvalidRequest",
					`${space} exists`,
					"com.atproto.space.createSpace",
				);
			}

			createdSpaces.push({ service, ...params });

			return { uri: `at://${COMMUNITY}/${params.spaceType}/${params.skey}` };
		},
		deleteSpace: async (_session: PdsSession, space: string) => {
			deletedSpaces.push(space);
		},
		putRecord: async (
			_session: PdsSession,
			write: { space: string; collection: string; record: Record<string, unknown> },
		) => {
			writes.push({ service, ...write });

			return { uri: `${write.space}/${write.collection}`, cid: "bafycid" };
		},
		putRepoRecord: async (
			_session: PdsSession,
			write: { collection: string; rkey: string; record: Record<string, unknown> },
		) => {
			writes.push({ service, space: PUBLIC_REPO, ...write });

			return { uri: `at://${sessionDid}/${write.collection}/${write.rkey}`, cid: "bafycid" };
		},
	} as unknown as PdsClient;
};

const clients = new Map<string, PdsClient>();

const clientFor = (endpoint: string): PdsClient => {
	const existing = clients.get(endpoint);

	if (existing) return existing;

	const client = fakeClient(endpoint);

	clients.set(endpoint, client);

	return client;
};

const fakeSpaces = (): SpaceRegistry => {
	return {
		register: async (space) => {
			registered.push(space);
		},
		forget: async (uri) => {
			forgottenSpaces.push(uri);
		},
	};
};

const fakeCredentials = (): CommunityCredentials => {
	return {
		clientFor,
		store: async (credentials: StoredCredentials) => {
			stored.push(credentials);
		},
		forget: async (community: string) => {
			forgotten.push(community);
		},
	} as unknown as CommunityCredentials;
};

let attempted: string[];
let rejectFirst: number;

const fakeAdmin = (): PdsAdmin => {
	return {
		createInviteCode: async () => ({ code: "invite-1" }),
		createAccount: async (params: { handle: string }) => {
			attempted.push(params.handle);

			if (attempted.length <= rejectFirst) {
				throw new XrpcError(
					400,
					"HandleNotAvailable",
					`Handle already taken: ${params.handle}`,
					"com.atproto.server.createAccount",
				);
			}

			return { did: COMMUNITY, handle: params.handle };
		},
	} as unknown as PdsAdmin;
};

const create = (name: string, settings: { overrideUserNameColors?: boolean } = {}) => {
	return new CommunityProvisioner({
		pds: clientFor(OURS),
		admin: fakeAdmin(),
		credentials: fakeCredentials(),
		spaces: fakeSpaces(),
		handleDomain: "colibri.test",
		appviewService: APPVIEW_SERVICE,
		now: () => new Date("2026-08-23T00:00:00.000Z"),
	}).create({ name, creator: CREATOR, ...settings });
};

const provisioner = () => {
	return new CommunityProvisioner({
		pds: clientFor(OURS),
		admin: null,
		credentials: fakeCredentials(),
		spaces: fakeSpaces(),
		handleDomain: "colibri.test",
		appviewService: APPVIEW_SERVICE,
		now: () => new Date("2026-08-23T00:00:00.000Z"),
	});
};

const adopt = () => {
	return provisioner().adopt({
		did: COMMUNITY,
		pdsEndpoint: THEIRS,
		identifier: "byo.example",
		password: "hunter2",
		name: "Brought My Own",
		creator: CREATOR,
	});
};

beforeEach(() => {
	writes = [];
	createdSpaces = [];
	stored = [];
	forgotten = [];
	existingSpaces = [];
	unlistedSpaces = [];
	listFilters = [];
	deletedSpaces = [];
	sessionDid = COMMUNITY;
	registered = [];
	forgottenSpaces = [];
	attempted = [];
	rejectFirst = 0;
	clients.clear();
});

describe("minting a handle", () => {
	it("mints a random prefix rather than one derived from the name", async () => {
		const first = await create("The Best Gaming Community");
		const second = await create("The Best Gaming Community");

		expect(first.handle).not.toBe(second.handle);
		expect(first.handle).not.toContain("gaming");
	});

	it("stays inside the three to eighteen characters a PDS accepts", async () => {
		for (const name of ["Hi", "The Best Gaming Community", "!!!"]) {
			const result = await create(name);
			const prefix = result.handle.split(".")[0] ?? "";

			expect(prefix.length).toBeGreaterThanOrEqual(3);
			expect(prefix.length).toBeLessThanOrEqual(18);
		}
	});

	it("mints a prefix a handle validator accepts", async () => {
		const result = await create("Gaming");

		expect(result.handle.split(".")[0]).toMatch(/^[a-z][a-z0-9]*$/);
	});

	it("retries with a fresh handle when the first one is taken", async () => {
		rejectFirst = 1;

		const result = await create("Gaming");

		expect(attempted).toHaveLength(2);
		expect(attempted[0]).not.toBe(attempted[1]);
		expect(result.handle).toBe(attempted[1]);
	});

	it("gives up after five attempts and reports the collision", async () => {
		const admin = {
			createInviteCode: async () => ({ code: "invite-1" }),
			createAccount: async (params: { handle: string }) => {
				attempted.push(params.handle);

				throw new XrpcError(
					400,
					"HandleNotAvailable",
					`Handle already taken: ${params.handle}`,
					"com.atproto.server.createAccount",
				);
			},
		} as unknown as PdsAdmin;

		await expect(
			new CommunityProvisioner({
				pds: clientFor(OURS),
				admin,
				credentials: fakeCredentials(),
				spaces: fakeSpaces(),
				handleDomain: "colibri.test",
				appviewService: APPVIEW_SERVICE,
				now: () => new Date("2026-08-23T00:00:00.000Z"),
			}).create({ name: "Gaming", creator: CREATOR }),
		).rejects.toMatchObject({ code: "HandleNotAvailable" });

		expect(attempted).toHaveLength(5);
	});
});

describe("adopting an existing account", () => {
	it("creates every space on the account's own PDS, never the AppView's", async () => {
		await adopt();

		expect(createdSpaces.length).toBeGreaterThan(0);
		expect(new Set(createdSpaces.map((space) => space.service))).toEqual(new Set([THEIRS]));
		expect(new Set(writes.map((write) => write.service))).toEqual(new Set([THEIRS]));
	});

	it("stamps the AppView as the managing app, without the service fragment", async () => {
		await adopt();

		const profile = writes.find(
			(write) => write.collection === "social.colibri.beta.community",
		)?.record;

		expect(profile?.managingApp).toBe(APPVIEW);
		expect(profile?.name).toBe("Brought My Own");
	});

	it("publishes the managing app in the account's public repo", async () => {
		await adopt();

		const host = writes.find((write) => write.collection === "social.colibri.beta.community.host");

		expect(host?.space).toBe(PUBLIC_REPO);
		expect(host?.service).toBe(THEIRS);

		expect(host?.record).toEqual({
			$type: "social.colibri.beta.community.host",
			managingApp: APPVIEW,
			updatedAt: expect.any(String),
		});
	});

	it("stores the credentials against the account's own PDS", async () => {
		await adopt();

		expect(stored).toEqual([
			{
				community: COMMUNITY,
				pdsEndpoint: THEIRS,
				identifier: "byo.example",
				password: "hunter2",
				source: "registered",
			},
		]);
	});

	it("keeps the account's own handle rather than minting one", async () => {
		const result = await adopt();

		expect(result.handle).toBe("byo.example");
		expect(result.did).toBe(COMMUNITY);
	});

	it("seeds the same starter layout community.create does", async () => {
		const result = await adopt();

		expect(result.channels.text).toContain("social.colibri.beta.channel.text");
		expect(result.channels.voice).toContain("social.colibri.beta.channel.voice");

		const collections = writes.map((write) => write.collection);

		expect(collections).toContain("social.colibri.beta.role");
		expect(collections).toContain("social.colibri.beta.member");
		expect(collections).toContain("social.colibri.beta.category");
		expect(collections).toContain("social.colibri.beta.community.settings");
	});

	it("creates a default members role that the creator holds next to the owner role", async () => {
		const result = await adopt();

		const roles = writes.filter((write) => write.collection === "social.colibri.beta.role");

		expect(roles.map((write) => write.record)).toEqual([
			expect.objectContaining({ name: "Owner", protected: true }),
			expect.objectContaining({
				name: "Members",
				permissions: [...DEFAULT_ROLE_PERMISSIONS],
				position: 0,
				default: true,
			}),
		]);

		const creator = writes.find((write) => write.collection === "social.colibri.beta.member");

		expect(creator?.record.roles).toEqual([result.ownerRole, result.memberRole]);
	});

	it("records every space it creates, so the sync engine can find them", async () => {
		const provisioned = await adopt();

		expect(registered.map((space) => space.uri).sort()).toEqual(
			[
				...Object.values(communitySpaces(COMMUNITY)),
				provisioned.channels.text,
				provisioned.channels.voice,
			].sort(),
		);

		for (const space of registered) {
			expect(space.community).toBe(COMMUNITY);
			expect(space.host).toBe(THEIRS);
		}
	});

	it("records a space only after the PDS accepted it", async () => {
		await adopt();

		expect(registered).toHaveLength(createdSpaces.length);
	});

	it("refuses credentials that authenticate a different account", async () => {
		sessionDid = "did:plc:someone-else";

		await expect(adopt()).rejects.toThrow(ProvisioningRefused);
		await expect(adopt()).rejects.toMatchObject({ reason: "identityMismatch" });
		expect(stored).toEqual([]);
		expect(createdSpaces).toEqual([]);
	});

	it("refuses an account that already has community spaces", async () => {
		existingSpaces = [communitySpaces(COMMUNITY).members];

		await expect(adopt()).rejects.toMatchObject({ reason: "alreadyASpaceCommunity" });
		expect(stored).toEqual([]);
		expect(createdSpaces).toEqual([]);
	});

	it("resumes an adoption that left community spaces its PDS does not list", async () => {
		unlistedSpaces = [communitySpaces(COMMUNITY).profile];

		const provisioned = await adopt();

		expect(provisioned.spaces).toEqual(communitySpaces(COMMUNITY));
		expect(registered.map((space) => space.uri)).toContain(communitySpaces(COMMUNITY).profile);
	});

	it("checks for existing spaces one community space type at a time", async () => {
		await adopt();

		expect(listFilters).toEqual([
			{ spaceDid: COMMUNITY, spaceType: SPACE_TYPES.communityProfile },
			{ spaceDid: COMMUNITY, spaceType: SPACE_TYPES.communityConfiguration },
			{ spaceDid: COMMUNITY, spaceType: SPACE_TYPES.communityMembers },
			{ spaceDid: COMMUNITY, spaceType: SPACE_TYPES.communityModeration },
		]);
	});

	it("refuses to provision a new account with no PDS admin password", async () => {
		await expect(provisioner().create({ name: "Nope", creator: CREATOR })).rejects.toMatchObject({
			reason: "adminUnavailable",
		});
	});
});

describe("space policies", () => {
	const managed = {
		$type: "com.atproto.managedspace.policy",
		managingApp: APPVIEW_SERVICE,
	};

	it("routes every space through this AppView, the profile included", async () => {
		await adopt();

		expect(createdSpaces.length).toBeGreaterThan(0);

		for (const space of createdSpaces) {
			expect(space.policy).toEqual(managed);
		}
	});

	it("makes the profile readable by anyone when the community is discoverable", async () => {
		await provisioner().adopt({
			did: COMMUNITY,
			pdsEndpoint: THEIRS,
			identifier: "byo.example",
			password: "hunter2",
			name: "Brought My Own",
			creator: CREATOR,
			discoverable: true,
		});

		const profile = createdSpaces.find((space) => space.spaceType === SPACE_TYPES.communityProfile);

		expect(profile?.policy).toEqual({
			$type: "com.atproto.memberspace.policy",
			publicRead: true,
		});

		for (const space of createdSpaces) {
			if (space.spaceType === SPACE_TYPES.communityProfile) continue;

			expect(space.policy).toEqual(managed);
		}
	});
});

describe("channel spaces", () => {
	it("forgets a channel space when the channel is deleted", async () => {
		const provisioned = await adopt();
		const host = { pds: clientFor(THEIRS), session: {} as never };

		await provisioner().deleteChannel(host, provisioned.channels.text);

		expect(forgottenSpaces).toEqual([provisioned.channels.text]);
	});

	it("forgets every community space when the community is destroyed", async () => {
		await adopt();

		const host = { pds: clientFor(THEIRS), session: {} as never };
		const spaces = Object.values(communitySpaces(COMMUNITY));

		await provisioner().destroy(COMMUNITY, host, spaces);

		expect(forgottenSpaces.sort()).toEqual([...spaces].sort());
	});

	it("deletes the channel spaces too, so nothing is left behind on someone else's PDS", async () => {
		const provisioned = await adopt();
		const host = { pds: clientFor(THEIRS), session: {} as never };

		const spaces = [
			...Object.values(communitySpaces(COMMUNITY)),
			provisioned.channels.text,
			provisioned.channels.voice,
		];

		await provisioner().destroy(COMMUNITY, host, spaces);

		expect(deletedSpaces).toContain(provisioned.channels.text);
		expect(deletedSpaces).toContain(provisioned.channels.voice);
		expect(forgottenSpaces).toContain(provisioned.channels.text);
		expect(forgottenSpaces).toContain(provisioned.channels.voice);
		expect(forgotten).toEqual([COMMUNITY]);
	});
});

describe("seeding settings", () => {
	const settingsRecord = () => {
		return writes.find((write) => write.collection === "social.colibri.beta.community.settings")
			?.record;
	};

	it("leaves the name colour override off unless asked", async () => {
		await create("Plain");
		expect(settingsRecord()).not.toHaveProperty("overrideUserNameColors");
	});

	it("turns the name colour override on when the creator asks for it", async () => {
		await create("Coloured", { overrideUserNameColors: true });
		expect(settingsRecord()?.overrideUserNameColors).toBe(true);
	});
});

type HostGrant = {
	spaceType: string;
	authority: string;
	collection: string[];
	action: string[];
	manage: string[];
};

const hostGrants = (): HostGrant[] => {
	const path = createRequire(import.meta.url).resolve(
		"@colibri-social/lexicons/lexicons/social/colibri/beta/permissionHost.json",
	);

	const lexicon = JSON.parse(readFileSync(path, "utf8")) as {
		defs: { main: { permissions: HostGrant[] } };
	};

	return lexicon.defs.main.permissions;
};

const spaceTypeOf = (space: string): string => {
	return space.replace(/^at:(\/\/|space\/)/, "").split("/")[1] ?? "";
};

describe("the host permission set", () => {
	it("grants every space and record a BYO host account seeds", async () => {
		await adopt();

		const grants = hostGrants();

		const grantFor = (spaceType: string) => {
			return grants.find((grant) => grant.spaceType === spaceType);
		};

		const ungrantedSpaces = createdSpaces
			.filter((space) => !grantFor(space.spaceType)?.manage.includes("create"))
			.map((space) => space.spaceType);

		const ungrantedWrites = writes
			.filter((write) => write.space !== PUBLIC_REPO)
			.filter((write) => {
				const grant = grantFor(spaceTypeOf(write.space));

				return !grant?.action.includes("create") || !grant.collection.includes(write.collection);
			})
			.map((write) => `${spaceTypeOf(write.space)} ${write.collection}`);

		expect(writes.length).toBeGreaterThan(0);
		expect(ungrantedSpaces).toEqual([]);
		expect(ungrantedWrites).toEqual([]);
	});

	it("covers the existence check with a read on each community space type", async () => {
		await adopt();

		const grants = hostGrants();

		for (const filter of listFilters) {
			const grant = grants.find((entry) => entry.spaceType === filter.spaceType);

			expect(grant?.action).toContain("read");
		}
	});

	it("only grants the account its own spaces", () => {
		for (const grant of hostGrants()) expect(grant.authority).toBe("self");
	});
});
