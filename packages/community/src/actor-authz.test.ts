import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommunityLoader } from "./loader.js";

const COMMUNITY = "did:plc:community";
const OTHER = "did:plc:other";
const MEMBER = "did:plc:member";
const BANNED = "did:plc:banned";
const RETURNED = "did:plc:returned";
const STRANGER = "did:plc:stranger";
const NOW = "2026-08-23T00:00:00.000Z";

let database: TestDatabase;
let loader: CommunityLoader;

const role = (rkey: string, position: number) => {
	return { community: COMMUNITY, rkey, name: rkey, permissions: [], position };
};

const verdict = (rkey: string, subject: string, action: "ban" | "unban") => {
	return {
		community: COMMUNITY,
		rkey,
		subject,
		action,
		createdBy: COMMUNITY,
		createdAt: NOW,
	};
};

beforeEach(async () => {
	database = await openTestDatabase();
	loader = new CommunityLoader({ db: database.db, tables: database.tables });

	const { members, moderationLog, roles } = database.tables;

	await database.db.insert(roles).values([role("low", 1), role("high", 2), role("unheld", 3)]);

	await database.db.insert(members).values([
		{ community: COMMUNITY, did: MEMBER, roles: ["low", "high"], joinedAt: NOW },
		{ community: COMMUNITY, did: RETURNED, roles: ["low"], joinedAt: NOW },
		{ community: OTHER, did: STRANGER, roles: ["high"], joinedAt: NOW },
	]);

	await database.db
		.insert(moderationLog)
		.values([
			verdict("1", BANNED, "ban"),
			verdict("2", RETURNED, "ban"),
			verdict("3", RETURNED, "unban"),
		]);
});

afterEach(async () => {
	await database.destroy();
});

it("gives each actor their own roles and ban state when loaded together", async () => {
	const actors = [MEMBER, BANNED, RETURNED, STRANGER, COMMUNITY];
	const together = await Promise.all(actors.map((actor) => loader.authz(COMMUNITY, actor)));

	const summary = together.map((authz) => ({
		actor: authz.actor,
		isMember: authz.member !== null,
		isBanned: authz.isBanned,
		roles: authz.roles.map((held) => held.rkey),
	}));

	expect(summary).toEqual([
		{ actor: MEMBER, isMember: true, isBanned: false, roles: ["high", "low"] },
		{ actor: BANNED, isMember: false, isBanned: true, roles: [] },
		{ actor: RETURNED, isMember: true, isBanned: false, roles: ["low"] },
		{ actor: STRANGER, isMember: false, isBanned: false, roles: [] },
		{ actor: COMMUNITY, isMember: false, isBanned: false, roles: [] },
	]);

	for (const authz of together) {
		expect(await loader.authz(COMMUNITY, authz.actor)).toEqual(authz);
	}
});

it("keeps communities apart when they are loaded at the same time", async () => {
	const [here, there] = await Promise.all([
		loader.authz(COMMUNITY, STRANGER),
		loader.authz(OTHER, STRANGER),
	]);

	expect(here.member).toBeNull();
	expect(there.member?.did).toBe(STRANGER);
});

it("reads the members once for many actors", async () => {
	const select = vi.spyOn(database.db, "select");

	await loader.authz(COMMUNITY, MEMBER);

	const alone = select.mock.calls.length;

	select.mockClear();

	await Promise.all(
		Array.from({ length: 50 }, (_, index) => loader.authz(COMMUNITY, `did:plc:${index}`)),
	);

	expect(select.mock.calls.length).toBeLessThanOrEqual(alone);
});
