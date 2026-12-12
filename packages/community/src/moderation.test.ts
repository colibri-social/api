import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { communitySpaces } from "@colibri-social/lexicons";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommunityLoader } from "./loader.js";
import { Membership, MembershipError } from "./membership.js";
import { Moderation, ModerationError } from "./moderation.js";
import type { CommunityWriter, RecordWrite } from "./writes.js";

const COMMUNITY = "did:plc:community";
const OWNER = "did:plc:owner";
const MOD = "did:plc:moderator";
const MEMBER = "did:plc:member";
const OUTSIDER = "did:plc:outsider";
const NOW = new Date("2026-08-23T00:00:00.000Z");

let database: TestDatabase;
let loader: CommunityLoader;
let membership: Membership;
let moderation: Moderation;
let writes: Array<{ community: string; write: RecordWrite }>;
let removals: Array<{ community: string; rkey: string; collection: string }>;

const fakeWriter = (): CommunityWriter => {
	const writer = {
		spaces: (community: string) => communitySpaces(community),
		put: async (community: string, write: RecordWrite) => {
			writes.push({ community, write });

			const rkey = write.rkey ?? `generated-${writes.length}`;

			if (write.collection === "social.colibri.beta.member") {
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

			if (write.collection === "social.colibri.beta.moderation") {
				const record = write.record as {
					action: "ban" | "unban" | "kick";
					subject: string;
					createdBy: string;
					createdAt: string;
					reason?: string;
				};

				await database.db.insert(database.tables.moderationLog).values({
					community,
					rkey,
					action: record.action,
					subject: record.subject,
					reason: record.reason ?? null,
					createdBy: record.createdBy,
					createdAt: record.createdAt,
				});
			}

			return { uri: `at://${community}/${write.collection}/${rkey}`, rkey };
		},
		remove: async (
			community: string,
			params: { space: string; collection: string; rkey: string },
		) => {
			removals.push({ community, collection: params.collection, rkey: params.rkey });

			if (params.collection === "social.colibri.beta.member") {
				const { and, eq } = await import("drizzle-orm");

				await database.db
					.delete(database.tables.members)
					.where(
						and(
							eq(database.tables.members.community, community),
							eq(database.tables.members.did, params.rkey),
						),
					);
			}
		},
		createSpaceFor: async () => ({ space: "at://space" }),
		deleteSpaceFor: async () => undefined,
	};

	return writer as unknown as CommunityWriter;
};

const addRole = (
	rkey: string,
	position: number,
	isProtected = false,
	permissions: string[] = [],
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
		channelOverrides: [],
	});
};

const addDefaultRole = (rkey: string) => {
	return database.db.insert(database.tables.roles).values({
		community: COMMUNITY,
		rkey,
		name: "Members",
		permissions: ["thread.create"],
		position: 0,
		isDefault: true,
	});
};

const rolesOf = async (did: string): Promise<string[] | undefined> => {
	return (await loader.authz(COMMUNITY, did)).member?.roles;
};

const addMember = (did: string, roles: string[]) => {
	return database.db.insert(database.tables.members).values({
		community: COMMUNITY,
		did,
		roles,
		joinedAt: NOW.toISOString(),
		nickname: null,
	});
};

const addCommunity = (requiresApproval: boolean) => {
	const spaces = communitySpaces(COMMUNITY);

	return database.db.insert(database.tables.communities).values({
		did: COMMUNITY,
		name: "Test",
		requiresApproval,
		linkEmbeds: true,
		labelers: [],
		profileSpace: spaces.profile,
		configSpace: spaces.configuration,
		membersSpace: spaces.members,
		moderationSpace: spaces.moderation,
		indexedAt: NOW.toISOString(),
	});
};

const INVITE = "invite-code";

const addInvitation = (maxUses: number | null = null, skipApproval = false) => {
	return database.db.insert(database.tables.invitations).values({
		code: INVITE,
		community: COMMUNITY,
		createdBy: OWNER,
		active: true,
		uses: 0,
		maxUses,
		createdAt: NOW.toISOString(),
		expiresAt: null,
		skipApproval,
	});
};

const usesOf = async (code: string): Promise<number | undefined> => {
	const { eq } = await import("drizzle-orm");

	const [row] = await database.db
		.select()
		.from(database.tables.invitations)
		.where(eq(database.tables.invitations.code, code));

	return row?.uses;
};

const applicationOf = async (did: string) => {
	const { and, eq } = await import("drizzle-orm");

	const [row] = await database.db
		.select()
		.from(database.tables.applications)
		.where(
			and(
				eq(database.tables.applications.community, COMMUNITY),
				eq(database.tables.applications.did, did),
			),
		);

	return row;
};

const requireApproval = async (): Promise<void> => {
	const { eq } = await import("drizzle-orm");

	await database.db
		.update(database.tables.communities)
		.set({ requiresApproval: true })
		.where(eq(database.tables.communities.did, COMMUNITY));
};

beforeEach(async () => {
	database = await openTestDatabase();
	writes = [];
	removals = [];
	loader = new CommunityLoader({ db: database.db, tables: database.tables });

	const writer = fakeWriter();

	membership = new Membership({
		db: database.db,
		tables: database.tables,
		loader,
		writer,
		now: () => NOW,
	});

	moderation = new Moderation({
		db: database.db,
		tables: database.tables,
		loader,
		writer,
		membership,
		now: () => NOW,
	});

	await addCommunity(false);
	await addRole("owner", 1000, true);
	await addRole("mod", 100, false, ["member.kick", "member.ban"]);
	await addMember(OWNER, ["owner"]);
	await addMember(MOD, ["mod"]);
	await addMember(MEMBER, []);
});

afterEach(async () => {
	await database.destroy();
});

describe("default roles", () => {
	beforeEach(async () => {
		await addDefaultRole("members");
	});

	it("gives a joiner every default role", async () => {
		expect(await membership.join(COMMUNITY, OUTSIDER)).toEqual({
			status: "joined",
			roles: ["members"],
		});

		expect(await rolesOf(OUTSIDER)).toEqual(["members"]);

		const authz = await loader.authz(COMMUNITY, OUTSIDER);

		expect(authz.roles.map((role) => role.rkey)).toEqual(["members"]);
	});

	it("gives an invited joiner every default role", async () => {
		await addInvitation(1);

		await membership.join(COMMUNITY, OUTSIDER, INVITE);
		expect(await rolesOf(OUTSIDER)).toEqual(["members"]);
	});

	it("gives an approved applicant every default role", async () => {
		await requireApproval();
		await membership.join(COMMUNITY, OUTSIDER);

		expect(await membership.approve(COMMUNITY, OUTSIDER)).toEqual(["members"]);
		expect(await rolesOf(OUTSIDER)).toEqual(["members"]);
	});

	it("keeps every default role when roles are set without it", async () => {
		await addMember(OUTSIDER, ["members"]);

		expect(await membership.setRoles(COMMUNITY, OWNER, OUTSIDER, ["mod"])).toEqual([
			"mod",
			"members",
		]);

		expect(await rolesOf(OUTSIDER)).toEqual(["mod", "members"]);

		expect(await membership.setRoles(COMMUNITY, OWNER, OUTSIDER, [])).toEqual(["members"]);
		expect(await rolesOf(OUTSIDER)).toEqual(["members"]);
	});

	it("adds a missing default role back when roles change", async () => {
		await addMember(OUTSIDER, []);

		expect(await membership.setRoles(COMMUNITY, MOD, OUTSIDER, [])).toEqual(["members"]);
	});

	it("keeps the default role on both sides of an ownership transfer", async () => {
		await addMember(OUTSIDER, ["members"]);

		const transfer = await membership.transferOwnership(COMMUNITY, OWNER, OUTSIDER);

		expect(transfer.owner).toEqual(["members", "owner"]);
		expect(transfer.previousOwner).toEqual(["members"]);
	});

	it("merges default roles with the roles granted on admission", async () => {
		expect(await membership.admit(COMMUNITY, OUTSIDER, ["mod", "members"])).toEqual([
			"mod",
			"members",
		]);

		expect(await rolesOf(OUTSIDER)).toEqual(["mod", "members"]);
	});
});

describe("joining", () => {
	it("admits straight away when the community is open", async () => {
		expect(await membership.join(COMMUNITY, OUTSIDER)).toEqual({ status: "joined", roles: [] });

		const authz = await loader.authz(COMMUNITY, OUTSIDER);

		expect(authz.member).not.toBeNull();
	});

	it("holds an application when the community requires approval", async () => {
		await requireApproval();

		expect(await membership.join(COMMUNITY, OUTSIDER)).toEqual({ status: "pending" });
		expect((await loader.authz(COMMUNITY, OUTSIDER)).member).toBeNull();

		await membership.approve(COMMUNITY, OUTSIDER);
		expect((await loader.authz(COMMUNITY, OUTSIDER)).member).not.toBeNull();
	});

	it("holds an application even when the joiner carries an invitation", async () => {
		await requireApproval();
		await addInvitation(1);

		expect(await membership.join(COMMUNITY, OUTSIDER, INVITE)).toEqual({ status: "pending" });
		expect((await loader.authz(COMMUNITY, OUTSIDER)).member).toBeNull();
		expect(await usesOf(INVITE)).toBe(0);
	});

	it("admits straight away with an invitation that skips approval", async () => {
		await requireApproval();
		await addInvitation(1, true);

		expect(await membership.join(COMMUNITY, OUTSIDER, INVITE)).toEqual({
			status: "joined",
			roles: [],
		});

		expect((await loader.authz(COMMUNITY, OUTSIDER)).member).not.toBeNull();
		expect(await applicationOf(OUTSIDER)).toBeUndefined();
		expect(await usesOf(INVITE)).toBe(1);
	});

	it("spends the invitation when the application is approved", async () => {
		await requireApproval();
		await addInvitation(1);
		await membership.join(COMMUNITY, OUTSIDER, INVITE);

		await membership.approve(COMMUNITY, OUTSIDER);
		expect((await loader.authz(COMMUNITY, OUTSIDER)).member).not.toBeNull();
		expect(await usesOf(INVITE)).toBe(1);
	});

	it("leaves the invitation unspent when the application is dismissed", async () => {
		await requireApproval();
		await addInvitation(1);
		await membership.join(COMMUNITY, OUTSIDER, INVITE);

		await membership.dismiss(COMMUNITY, OUTSIDER, true);
		expect(await usesOf(INVITE)).toBe(0);
	});

	it("records the invitation on an application that started without one", async () => {
		await requireApproval();
		await addInvitation();
		await membership.join(COMMUNITY, OUTSIDER);
		await membership.join(COMMUNITY, OUTSIDER, INVITE);

		await membership.approve(COMMUNITY, OUTSIDER);
		expect(await usesOf(INVITE)).toBe(1);
	});

	it("refuses an unusable invitation before filing an application", async () => {
		await requireApproval();

		await expect(membership.join(COMMUNITY, OUTSIDER, INVITE)).rejects.toMatchObject({
			failure: "invitationNotFound",
		});

		expect(await applicationOf(OUTSIDER)).toBeUndefined();
	});

	it("admits an invited joiner straight away when the community is open", async () => {
		await addInvitation(1);

		expect(await membership.join(COMMUNITY, OUTSIDER, INVITE)).toEqual({
			status: "joined",
			roles: [],
		});

		expect((await loader.authz(COMMUNITY, OUTSIDER)).member).not.toBeNull();
		expect(await usesOf(INVITE)).toBe(1);
	});

	it("refuses someone who is already a member", async () => {
		await expect(membership.join(COMMUNITY, MEMBER)).rejects.toMatchObject({
			failure: "alreadyMember",
		});
	});

	it("refuses a banned user", async () => {
		await moderation.ban(COMMUNITY, OWNER, MEMBER);
		await expect(membership.join(COMMUNITY, MEMBER)).rejects.toMatchObject({ failure: "banned" });
	});

	it("refuses approving someone who never applied", async () => {
		await expect(membership.approve(COMMUNITY, OUTSIDER)).rejects.toBeInstanceOf(MembershipError);
	});

	it("refuses dismissing someone who never applied", async () => {
		await expect(membership.dismiss(COMMUNITY, OUTSIDER, true)).rejects.toMatchObject({
			failure: "applicationNotFound",
		});
	});

	it("dismisses and restores a real application", async () => {
		const { and, eq } = await import("drizzle-orm");

		await requireApproval();
		await membership.join(COMMUNITY, OUTSIDER);

		const dismissedAt = async () => {
			const [row] = await database.db
				.select()
				.from(database.tables.applications)
				.where(
					and(
						eq(database.tables.applications.community, COMMUNITY),
						eq(database.tables.applications.did, OUTSIDER),
					),
				);

			return row?.dismissedAt ?? null;
		};

		await membership.dismiss(COMMUNITY, OUTSIDER, true);
		expect(await dismissedAt()).not.toBeNull();

		await membership.dismiss(COMMUNITY, OUTSIDER, false);
		expect(await dismissedAt()).toBeNull();
	});
});

describe("leaving", () => {
	it("lets an ordinary member leave", async () => {
		await membership.leave(COMMUNITY, MEMBER);
		expect((await loader.authz(COMMUNITY, MEMBER)).member).toBeNull();
	});

	it("refuses to let the only administrator leave", async () => {
		await expect(membership.leave(COMMUNITY, OWNER)).rejects.toMatchObject({
			failure: "soleOwner",
		});
	});

	it("lets an administrator leave once another one exists", async () => {
		await addMember("did:plc:second", ["owner"]);
		await membership.leave(COMMUNITY, OWNER);
		expect((await loader.authz(COMMUNITY, OWNER)).member).toBeNull();
	});
});

describe("transferring ownership", () => {
	it("hands the owner role to the subject and takes it from the caller", async () => {
		await membership.setRoles(COMMUNITY, OWNER, OWNER, ["owner", "mod"]);

		const result = await membership.transferOwnership(COMMUNITY, OWNER, MEMBER);

		expect(result).toEqual({ owner: ["owner"], previousOwner: ["mod"] });
		expect((await loader.authz(COMMUNITY, MEMBER)).member?.roles).toEqual(["owner"]);
		expect((await loader.authz(COMMUNITY, OWNER)).member?.roles).toEqual(["mod"]);
	});

	it("keeps the subject's existing roles", async () => {
		await membership.transferOwnership(COMMUNITY, OWNER, MOD);
		expect((await loader.authz(COMMUNITY, MOD)).member?.roles).toEqual(["mod", "owner"]);
	});

	it("grants before it revokes so the community always has an owner", async () => {
		writes = [];
		await membership.transferOwnership(COMMUNITY, OWNER, MEMBER);
		expect(writes.map((entry) => entry.write.rkey)).toEqual([MEMBER, OWNER]);
	});

	it("lets the previous owner leave afterwards", async () => {
		await membership.transferOwnership(COMMUNITY, OWNER, MEMBER);
		await membership.leave(COMMUNITY, OWNER);
		expect((await loader.authz(COMMUNITY, OWNER)).member).toBeNull();
	});

	it("refuses anyone who does not hold the owner role", async () => {
		await expect(membership.transferOwnership(COMMUNITY, MOD, MEMBER)).rejects.toMatchObject({
			failure: "notOwner",
		});
	});

	it("refuses a subject who is not a member", async () => {
		await expect(membership.transferOwnership(COMMUNITY, OWNER, OUTSIDER)).rejects.toMatchObject({
			failure: "notMember",
		});
	});

	it("refuses a banned subject", async () => {
		await moderation.ban(COMMUNITY, OWNER, MEMBER);

		await expect(membership.transferOwnership(COMMUNITY, OWNER, MEMBER)).rejects.toMatchObject({
			failure: "banned",
		});
	});

	it("refuses a subject who already owns the community", async () => {
		await addMember("did:plc:second", ["owner"]);

		await expect(
			membership.transferOwnership(COMMUNITY, OWNER, "did:plc:second"),
		).rejects.toMatchObject({ failure: "alreadyOwner" });
	});

	it("lets the community itself hand its owner role to a member", async () => {
		const result = await membership.transferOwnership(COMMUNITY, COMMUNITY, MEMBER);

		expect(result).toEqual({ owner: ["owner"], previousOwner: [] });
	});
});

describe("hierarchy", () => {
	it("lets a moderator kick an ordinary member", async () => {
		await moderation.kick(COMMUNITY, MOD, MEMBER, "spam");
		expect((await loader.authz(COMMUNITY, MEMBER)).member).toBeNull();
	});

	it("refuses a moderator kicking an administrator", async () => {
		await expect(moderation.kick(COMMUNITY, MOD, OWNER)).rejects.toBeInstanceOf(MembershipError);
	});

	it("refuses an ordinary member kicking anyone", async () => {
		await expect(moderation.kick(COMMUNITY, MEMBER, MOD)).rejects.toBeInstanceOf(MembershipError);
	});

	it("refuses granting a role at or above your own", async () => {
		await expect(membership.setRoles(COMMUNITY, MOD, MEMBER, ["owner"])).rejects.toMatchObject({
			failure: "hierarchy",
		});
	});

	it("lets an administrator grant a lower role", async () => {
		await membership.setRoles(COMMUNITY, OWNER, MEMBER, ["mod"]);
		expect((await loader.authz(COMMUNITY, MEMBER)).member?.roles).toEqual(["mod"]);
	});

	it("tells a role that does not exist apart from one you cannot grant", async () => {
		await expect(
			membership.setRoles(COMMUNITY, OWNER, MEMBER, ["nosuchrole"]),
		).rejects.toMatchObject({ failure: "roleNotFound" });
	});

	it("lets you grant yourself a role below your own", async () => {
		await membership.setRoles(COMMUNITY, OWNER, OWNER, ["owner", "mod"]);
		expect((await loader.authz(COMMUNITY, OWNER)).member?.roles).toEqual(["owner", "mod"]);
	});

	it("lets you revoke a role below your own from yourself", async () => {
		await membership.setRoles(COMMUNITY, OWNER, OWNER, ["owner", "mod"]);
		await membership.setRoles(COMMUNITY, OWNER, OWNER, ["owner"]);
		expect((await loader.authz(COMMUNITY, OWNER)).member?.roles).toEqual(["owner"]);
	});

	it("refuses granting yourself a role above your own", async () => {
		await expect(membership.setRoles(COMMUNITY, MOD, MOD, ["mod", "owner"])).rejects.toMatchObject({
			failure: "hierarchy",
		});
	});

	it("refuses dropping your own highest role", async () => {
		await expect(membership.setRoles(COMMUNITY, MOD, MOD, [])).rejects.toMatchObject({
			failure: "hierarchy",
		});
	});

	describe("for a non-owner with role.manage", () => {
		const MANAGER = "did:plc:manager";
		const PEER = "did:plc:peer";

		beforeEach(async () => {
			await addRole("manager", 50, false, ["role.manage"]);
			await addRole("helper", 10);
			await addMember(MANAGER, ["manager"]);
			await addMember(PEER, ["manager"]);
		});

		it("grants and revokes a lower role for a lower member", async () => {
			await membership.setRoles(COMMUNITY, MANAGER, MEMBER, ["helper"]);
			expect(await rolesOf(MEMBER)).toEqual(["helper"]);

			await membership.setRoles(COMMUNITY, MANAGER, MEMBER, []);
			expect(await rolesOf(MEMBER)).toEqual([]);
		});

		it("adds a second lower role next to one the member holds", async () => {
			await addMember("did:plc:lower", ["helper"]);
			await addRole("badge", 5);

			await membership.setRoles(COMMUNITY, MANAGER, "did:plc:lower", ["helper", "badge"]);
			expect(await rolesOf("did:plc:lower")).toEqual(["helper", "badge"]);
		});

		it("refuses changing roles for a member of equal rank", async () => {
			await expect(
				membership.setRoles(COMMUNITY, MANAGER, PEER, ["manager", "helper"]),
			).rejects.toMatchObject({ failure: "hierarchy" });
		});

		it("refuses changing roles for a higher member", async () => {
			await expect(
				membership.setRoles(COMMUNITY, MANAGER, MOD, ["mod", "helper"]),
			).rejects.toMatchObject({ failure: "hierarchy" });
		});
	});

	describe("for an administrator", () => {
		const ADMIN = "did:plc:admin";
		const PEER = "did:plc:peer-admin";

		beforeEach(async () => {
			await addRole("admin", 500, false, ["community.admin"]);
			await addRole("helper", 10);
			await addMember(ADMIN, ["admin", "helper"]);
			await addMember(PEER, ["admin"]);
		});

		it("refuses dropping the role that makes it an administrator", async () => {
			await expect(membership.setRoles(COMMUNITY, ADMIN, ADMIN, ["helper"])).rejects.toMatchObject({
				failure: "hierarchy",
			});

			expect(await rolesOf(ADMIN)).toEqual(["admin", "helper"]);
		});

		it("revokes a lower role from itself", async () => {
			await membership.setRoles(COMMUNITY, ADMIN, ADMIN, ["admin"]);
			expect(await rolesOf(ADMIN)).toEqual(["admin"]);
		});

		it("refuses granting a role above its own", async () => {
			await expect(membership.setRoles(COMMUNITY, ADMIN, MEMBER, ["admin"])).rejects.toMatchObject({
				failure: "hierarchy",
			});
		});

		it("refuses changing roles for an administrator of equal rank", async () => {
			await expect(
				membership.setRoles(COMMUNITY, ADMIN, PEER, ["admin", "helper"]),
			).rejects.toMatchObject({ failure: "hierarchy" });
		});

		it("refuses kicking an administrator of equal rank", async () => {
			await expect(membership.kick(COMMUNITY, ADMIN, PEER)).rejects.toMatchObject({
				failure: "hierarchy",
			});
		});
	});
});

describe("banning", () => {
	it("removes the member record and logs the ban", async () => {
		await moderation.ban(COMMUNITY, OWNER, MEMBER, "spam");

		const authz = await loader.authz(COMMUNITY, MEMBER);

		expect(authz.member).toBeNull();
		expect(authz.isBanned).toBe(true);
		expect(removals.some((entry) => entry.rkey === MEMBER)).toBe(true);
	});

	it("does not touch the banned member's own records", async () => {
		await moderation.ban(COMMUNITY, OWNER, MEMBER);
		expect(removals.every((entry) => entry.collection === "social.colibri.beta.member")).toBe(true);
	});

	it("refuses banning twice", async () => {
		await moderation.ban(COMMUNITY, OWNER, MEMBER);

		await expect(moderation.ban(COMMUNITY, OWNER, MEMBER)).rejects.toMatchObject({
			failure: "alreadyBanned",
		});
	});

	it("lifts a ban with a later log entry rather than a deletion", async () => {
		await moderation.ban(COMMUNITY, OWNER, MEMBER);
		await moderation.unban(COMMUNITY, OWNER, MEMBER);

		expect((await loader.authz(COMMUNITY, MEMBER)).isBanned).toBe(false);

		const entries = await database.db.select().from(database.tables.moderationLog);

		expect(entries).toHaveLength(2);
	});

	it("refuses unbanning someone who is not banned", async () => {
		await expect(moderation.unban(COMMUNITY, OWNER, MEMBER)).rejects.toMatchObject({
			failure: "notBanned",
		});
	});

	it("lists only members whose most recent entry is a ban", async () => {
		await moderation.ban(COMMUNITY, OWNER, MEMBER);
		await moderation.ban(COMMUNITY, OWNER, OUTSIDER);
		await moderation.unban(COMMUNITY, OWNER, MEMBER);

		const { bans } = await moderation.listBans(COMMUNITY);

		expect(bans.map((entry) => entry.subject)).toEqual([OUTSIDER]);
	});

	it("pages through bans and stops handing out a cursor at the end", async () => {
		await moderation.ban(COMMUNITY, OWNER, MEMBER);
		await moderation.ban(COMMUNITY, OWNER, MOD);
		await moderation.ban(COMMUNITY, OWNER, OUTSIDER);

		const first = await moderation.listBans(COMMUNITY, { limit: 2 });

		expect(first.bans).toHaveLength(2);
		expect(first.cursor).toBe(first.bans.at(-1)?.rkey);

		const second = await moderation.listBans(COMMUNITY, { limit: 2, cursor: first.cursor });

		expect(second.bans).toHaveLength(1);
		expect(second.cursor).toBeUndefined();

		const seen = [...first.bans, ...second.bans].map((entry) => entry.subject);

		expect(new Set(seen)).toEqual(new Set([MEMBER, MOD, OUTSIDER]));
	});
});

describe("labels", () => {
	const space = "at://did:plc:community/space/social.colibri.beta.channel.text/3lkchan";
	const subject = { did: MEMBER, collection: "social.colibri.beta.message", rkey: "3lkmsg1" };

	it("writes a label into the space the content lives in", async () => {
		await moderation.applyLabel(COMMUNITY, space, subject, "hidden", { reason: "spam" });

		const written = writes.at(-1);

		expect(written?.write.space).toBe(space);
		expect(written?.write.collection).toBe("social.colibri.beta.label");
		expect(written?.write.record).toMatchObject({ val: "hidden", subject });
	});

	it("refuses retracting a label that was never applied", async () => {
		await expect(
			moderation.negateLabel(COMMUNITY, space, subject, "hidden"),
		).rejects.toBeInstanceOf(ModerationError);
	});

	it("retracts by writing a negating label", async () => {
		await database.db.insert(database.tables.labels).values({
			space,
			src: COMMUNITY,
			rkey: "3lklabel1",
			subjectDid: subject.did,
			subjectCollection: subject.collection,
			subjectRkey: subject.rkey,
			val: "hidden",
			scope: null,
			negated: false,
			reason: null,
			createdAt: NOW.toISOString(),
		});

		await moderation.negateLabel(COMMUNITY, space, subject, "hidden");
		expect(writes.at(-1)?.write.record).toMatchObject({ val: "hidden", neg: true });
	});
});

describe("what a logged action reports back", () => {
	it("names the record it wrote, so a caller can announce it", async () => {
		const logged = await moderation.ban(COMMUNITY, OWNER, MEMBER, "spam");

		const written = writes.at(-1)?.write;

		expect(logged).toEqual({
			rkey: `generated-${writes.length}`,
			action: "ban",
			createdAt: NOW.toISOString(),
		});

		expect(written?.record).toMatchObject({ action: "ban", subject: MEMBER, reason: "spam" });
	});

	it("reports a kick and an unban the same way", async () => {
		const kicked = await moderation.kick(COMMUNITY, OWNER, MEMBER);

		expect(kicked.action).toBe("kick");

		await moderation.ban(COMMUNITY, OWNER, OUTSIDER);

		const unbanned = await moderation.unban(COMMUNITY, OWNER, OUTSIDER);

		expect(unbanned.action).toBe("unban");
		expect(unbanned.rkey).not.toBe(kicked.rkey);
	});
});
