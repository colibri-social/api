import type { TestDatabase } from "@colibri-social/appview-db";

export const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";

export const seedRole = async (
	database: TestDatabase,
	rkey: string,
	permissions: string[],
	isProtected: boolean,
) => {
	await database.db.insert(database.tables.roles).values({
		community: COMMUNITY,
		rkey,
		name: isProtected ? "Owner" : "Role",
		permissions,
		position: isProtected ? 1000 : 1,
		protected: isProtected,
	});
};

export const seedMember = (
	database: TestDatabase,
	did: string,
	roles: string[],
	nickname: string | null = null,
) => {
	return database.db.insert(database.tables.members).values({
		community: COMMUNITY,
		did,
		roles,
		joinedAt: "2026-10-01T00:00:00.000Z",
		nickname,
	});
};
