import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import {
	CommunityLoader,
	type CommunityWriter,
	Membership,
	type RecordWrite,
} from "@colibri-social/community";
import { COLLECTIONS, channelSpace, communitySpaces, SPACE_TYPES } from "@colibri-social/lexicons";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { silentAnnouncer } from "../announce.js";
import type { AppContext } from "../context.js";
import { ActorViews } from "../views/actor.js";
import { CommunityViews } from "../views/community.js";
import { handleCreateCategory, handleUpdateCategory } from "./category.js";
import { handleTransferOwnership } from "./community-membership.js";

const COMMUNITY = "did:plc:community";
const OWNER = "did:plc:owner";
const MOD = "did:plc:moderator";
const MEMBER = "did:plc:member";
const STAFFER = "did:plc:staffer";
const EDITOR = "did:plc:editor";
const NOW = "2026-10-12T00:00:00.000Z";

type CategoryRecord = {
	name: string;
	channelOrder: string[];
	ownerOnly?: boolean;
	allowedRoles?: string[];
	allowedMembers?: string[];
	visibleToRoles?: string[];
	visibleToMembers?: string[];
	permissionOverrides?: PermissionOverride[];
};

type PermissionOverride = { role?: string; member?: string; allow: string[]; deny: string[] };

let database: TestDatabase;
let ctx: AppContext;
let communities: CommunityViews;
let membership: Membership;
let writer: CommunityWriter;
let announced: Array<{ community: string; frame: Record<string, unknown> }>;
let writes: Array<{ community: string; write: RecordWrite }>;

const fakeWriter = (): CommunityWriter => {
	const fake = {
		spaces: (community: string) => communitySpaces(community),
		put: async (community: string, write: RecordWrite) => {
			writes.push({ community, write });

			const rkey = write.rkey ?? `generated-${writes.length}`;

			if (write.collection === COLLECTIONS.member) {
				const record = write.record as { subject: string; roles?: string[]; joinedAt: string };

				await database.db
					.insert(database.tables.members)
					.values({
						community,
						did: record.subject,
						roles: record.roles ?? [],
						joinedAt: record.joinedAt,
						nickname: null,
					})
					.onConflictDoUpdate({
						target: [database.tables.members.community, database.tables.members.did],
						set: { roles: record.roles ?? [] },
					});
			}

			if (write.collection === COLLECTIONS.category) {
				const record = write.record as CategoryRecord;

				const fields = {
					name: record.name,
					channelOrder: record.channelOrder,
					ownerOnly: record.ownerOnly ?? false,
					allowedRoles: record.allowedRoles ?? [],
					allowedMembers: record.allowedMembers ?? [],
					visibleToRoles: record.visibleToRoles ?? [],
					visibleToMembers: record.visibleToMembers ?? [],
					permissionOverrides: record.permissionOverrides ?? null,
				};

				await database.db
					.insert(database.tables.categories)
					.values({ community, rkey, ...fields })
					.onConflictDoUpdate({
						target: [database.tables.categories.community, database.tables.categories.rkey],
						set: fields,
					});
			}

			return { uri: `at://${community}/${write.collection}/${rkey}`, rkey };
		},
		remove: async () => undefined,
		createSpaceFor: async () => ({ space: "at://space" }),
		deleteSpaceFor: async () => undefined,
	};

	return fake as unknown as CommunityWriter;
};

const addRole = (
	rkey: string,
	position: number,
	isProtected = false,
	permissions: string[] = [],
	isDefault = false,
) => {
	return database.db.insert(database.tables.roles).values({
		community: COMMUNITY,
		rkey,
		name: rkey,
		color: null,
		permissions,
		position,
		hoisted: false,
		mentionable: false,
		protected: isProtected,
		isDefault,
		channelOverrides: [],
	});
};

const addMember = (did: string, roles: string[]) => {
	return database.db.insert(database.tables.members).values({
		community: COMMUNITY,
		did,
		roles,
		joinedAt: NOW,
		nickname: null,
	});
};

const addChannel = (skey: string, category: string | null, visibleToMembers: string[] = []) => {
	return database.db.insert(database.tables.channels).values({
		space: channelSpace(COMMUNITY, SPACE_TYPES.channelText, skey),
		community: COMMUNITY,
		spaceType: SPACE_TYPES.channelText,
		skey,
		name: skey,
		description: null,
		category,
		position: 0,
		ownerOnly: false,
		allowedRoles: [],
		allowedMembers: [],
		visibleToRoles: [],
		visibleToMembers,
		linkEmbeds: null,
		migratedFrom: null,
	});
};

const readable = async (did: string) => {
	const authz = await ctx.loader.authz(COMMUNITY, did);

	return (await communities.channels(COMMUNITY, authz)).map((channel) => channel.name).sort();
};

beforeEach(async () => {
	database = await openTestDatabase();
	writes = [];
	announced = [];

	const loader = new CommunityLoader({ db: database.db, tables: database.tables });

	ctx = {
		announce: {
			...silentAnnouncer,
			toCommunity: (community: string, frame: Record<string, unknown>) =>
				announced.push({ community, frame }),
		},
		config: { PUBLIC_URL: "https://appview.test", SIGNING_KEY: "abcdef0123456789" },
		database,
		loader,
		identity: {
			resolveDid: async (did: string) => ({
				did,
				handle: "handle.invalid",
				pds: "",
				signingKey: "",
			}),
			resolveVerifiedHandles: async (dids: readonly string[]) =>
				new Map(dids.map((did) => [did, null])),
		},
	} as unknown as AppContext;

	communities = new CommunityViews(ctx, new ActorViews(ctx));
	writer = fakeWriter();
	membership = new Membership({ db: database.db, tables: database.tables, loader, writer });

	const spaces = communitySpaces(COMMUNITY);

	await database.db.insert(database.tables.communities).values({
		did: COMMUNITY,
		name: "Test",
		requiresApproval: false,
		linkEmbeds: true,
		labelers: [],
		profileSpace: spaces.profile,
		configSpace: spaces.configuration,
		membersSpace: spaces.members,
		moderationSpace: spaces.moderation,
		indexedAt: NOW,
	});

	await addRole("owner", 1000, true);
	await addRole("mod", 100, false, ["category.create", "category.update", "role.manage"]);
	await addRole("editor", 80, false, ["category.create", "category.update"]);
	await addRole("staff", 50);
	await addRole("lead", 500);
	await addMember(OWNER, ["owner"]);
	await addMember(MOD, ["mod"]);
	await addMember(EDITOR, ["editor"]);
	await addMember(MEMBER, []);
	await addMember(STAFFER, ["staff"]);
});

afterEach(async () => {
	await database.destroy();
});

describe("transferOwnership", () => {
	it("returns both members with their new roles and announces both", async () => {
		const result = await handleTransferOwnership(ctx, new ActorViews(ctx), membership, OWNER, {
			community: COMMUNITY,
			subject: MEMBER,
		});

		expect(result.owner.roles).toEqual(["owner"]);
		expect(result.previousOwner.roles).toEqual([]);

		expect(
			announced.map((entry) => (entry.frame.member as { actor: { did: string } }).actor.did),
		).toEqual([MEMBER, OWNER]);

		const authz = await ctx.loader.authz(COMMUNITY, MEMBER);

		expect(authz.roles.some((role) => role.protected)).toBe(true);
	});

	it("refuses a caller without the owner role as Forbidden", async () => {
		await expect(
			handleTransferOwnership(ctx, new ActorViews(ctx), membership, MOD, {
				community: COMMUNITY,
				subject: MEMBER,
			}),
		).rejects.toMatchObject({ customErrorName: "Forbidden" });
	});

	it("refuses a subject who is not a member", async () => {
		await expect(
			handleTransferOwnership(ctx, new ActorViews(ctx), membership, OWNER, {
				community: COMMUNITY,
				subject: "did:plc:stranger",
			}),
		).rejects.toMatchObject({ customErrorName: "MemberNotFound" });
	});

	it("refuses a subject who already holds the owner role", async () => {
		await addMember("did:plc:coowner", ["owner"]);

		await expect(
			handleTransferOwnership(ctx, new ActorViews(ctx), membership, OWNER, {
				community: COMMUNITY,
				subject: "did:plc:coowner",
			}),
		).rejects.toMatchObject({ customErrorName: "AlreadyOwner" });
	});
});

const HIDDEN: PermissionOverride[] = [
	{ role: "members", allow: [], deny: ["channel.view"] },
	{ role: "staff", allow: ["channel.view"], deny: [] },
];

describe("category permissions", () => {
	beforeEach(async () => {
		await addRole("members", 0, false, [], true);

		for (const [did, roles] of [
			[MEMBER, ["members"]],
			[STAFFER, ["staff", "members"]],
		] as const) {
			await database.db
				.update(database.tables.members)
				.set({ roles: [...roles] })
				.where(eq(database.tables.members.did, did));
		}
	});

	it("stores the overrides on the record and serves them on the view", async () => {
		const { category } = await handleCreateCategory(ctx, writer, communities, COMMUNITY, MOD, {
			name: "Staff",
			permissionOverrides: [...HIDDEN, { member: STAFFER, allow: ["message.send"], deny: [] }],
		});

		expect(category).toMatchObject({
			name: "Staff",
			permissionOverrides: [...HIDDEN, { member: STAFFER, allow: ["message.send"], deny: [] }],
			private: true,
		});

		const record = writes.find((entry) => entry.write.collection === COLLECTIONS.category)?.write
			.record as CategoryRecord;

		expect(record).toEqual({
			$type: COLLECTIONS.category,
			name: "Staff",
			channelOrder: [],
			permissionOverrides: [...HIDDEN, { member: STAFFER, allow: ["message.send"], deny: [] }],
		});
	});

	it("adds the creator to a private category that leaves them out", async () => {
		await database.db
			.update(database.tables.members)
			.set({ roles: ["mod", "members"] })
			.where(eq(database.tables.members.did, MOD));

		const { category } = await handleCreateCategory(ctx, writer, communities, COMMUNITY, MOD, {
			name: "Staff",
			permissionOverrides: HIDDEN,
		});

		expect(category.permissionOverrides).toEqual([
			...HIDDEN,
			{ member: MOD, allow: ["channel.view"], deny: [] },
		]);
	});

	it("refuses an update that hides the category from the caller", async () => {
		await database.db
			.update(database.tables.members)
			.set({ roles: ["mod", "members"] })
			.where(eq(database.tables.members.did, MOD));

		const { category } = await handleCreateCategory(ctx, writer, communities, COMMUNITY, MOD, {
			name: "Staff",
		});

		await expect(
			handleUpdateCategory(ctx, writer, communities, COMMUNITY, MOD, category.rkey, {
				permissionOverrides: HIDDEN,
			}),
		).rejects.toMatchObject({ error: "SelfLockout" });
	});

	it("hides channels in a private category from members outside it", async () => {
		const { category } = await handleCreateCategory(ctx, writer, communities, COMMUNITY, MOD, {
			name: "Staff",
		});

		await addChannel("lounge", category.rkey);
		await addChannel("general", null);
		await addChannel("guests", category.rkey, [MEMBER]);

		await handleUpdateCategory(ctx, writer, communities, COMMUNITY, MOD, category.rkey, {
			permissionOverrides: HIDDEN,
		});

		expect(await readable(MEMBER)).toEqual(["general", "guests"]);
		expect(await readable(STAFFER)).toEqual(["general", "lounge"]);
		expect(await readable(OWNER)).toEqual(["general", "guests", "lounge"]);
	});

	it("leaves out a category without readable channels for members who can't manage it", async () => {
		const { category } = await handleCreateCategory(ctx, writer, communities, COMMUNITY, MOD, {
			name: "Staff",
		});

		await addChannel("lounge", category.rkey);

		await database.db
			.update(database.tables.categories)
			.set({ channelOrder: ["lounge"] })
			.where(eq(database.tables.categories.rkey, category.rkey));

		await handleUpdateCategory(ctx, writer, communities, COMMUNITY, MOD, category.rkey, {
			permissionOverrides: HIDDEN,
		});

		const visible = async (did: string) => {
			const authz = await ctx.loader.authz(COMMUNITY, did);

			return (await communities.categories(COMMUNITY, authz)).map((entry) => entry.name);
		};

		expect(await visible(MEMBER)).toEqual([]);
		expect(await visible(STAFFER)).toEqual(["Staff"]);
		expect(await visible(EDITOR)).toEqual(["Staff"]);
	});

	it("keeps the overrides when only the name changes", async () => {
		const { category } = await handleCreateCategory(ctx, writer, communities, COMMUNITY, MOD, {
			name: "Staff",
			permissionOverrides: HIDDEN,
		});

		const updated = await handleUpdateCategory(
			ctx,
			writer,
			communities,
			COMMUNITY,
			MOD,
			category.rkey,
			{ name: "Crew" },
		);

		expect(updated.category).toMatchObject({ name: "Crew", permissionOverrides: HIDDEN });

		const [row] = await database.db
			.select()
			.from(database.tables.categories)
			.where(
				and(
					eq(database.tables.categories.community, COMMUNITY),
					eq(database.tables.categories.rkey, category.rkey),
				),
			);

		expect(row?.permissionOverrides).toEqual(HIDDEN);
	});

	it("refuses overrides for a role at or above the caller's own", async () => {
		await expect(
			handleCreateCategory(ctx, writer, communities, COMMUNITY, MOD, {
				name: "Leads",
				permissionOverrides: [{ role: "lead", allow: ["channel.view"], deny: [] }],
			}),
		).rejects.toMatchObject({ customErrorName: "Forbidden" });
	});

	it("refuses overrides from a caller without role.manage", async () => {
		await expect(
			handleCreateCategory(ctx, writer, communities, COMMUNITY, EDITOR, {
				name: "Staff",
				permissionOverrides: HIDDEN,
			}),
		).rejects.toMatchObject({ customErrorName: "Forbidden" });
	});

	it("refuses changing a permission the caller doesn't have", async () => {
		await expect(
			handleCreateCategory(ctx, writer, communities, COMMUNITY, MOD, {
				name: "Stage",
				permissionOverrides: [{ role: "staff", allow: ["voice.moderate"], deny: [] }],
			}),
		).rejects.toMatchObject({ customErrorName: "Forbidden" });
	});

	it("rejects a permission that only exists Space-wide", async () => {
		await expect(
			handleCreateCategory(ctx, writer, communities, COMMUNITY, MOD, {
				name: "Staff",
				permissionOverrides: [{ role: "staff", allow: ["member.kick"], deny: [] }],
			}),
		).rejects.toMatchObject({ customErrorName: "InvalidRequest" });
	});
});
