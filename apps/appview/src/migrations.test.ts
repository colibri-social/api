import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { silentAnnouncer } from "./announce.js";
import type { AppContext } from "./context.js";
import { announceMigratedMembers, migrationJobs } from "./migrations.js";
import type { ServerFrame } from "./ws/events.js";

const NOW = "2026-12-01T00:00:00.000Z";
const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
const ADMIN = "did:plc:adminxxxxxxxxxxxxxxxxxxxxxxxx";
const MEMBER = "did:plc:memberxxxxxxxxxxxxxxxxxxxxxxx";
const OTHER = "did:plc:otherxxxxxxxxxxxxxxxxxxxxxxxx";

let database: TestDatabase;
let ctx: AppContext;
let announced: { did: string; frame: ServerFrame }[];
let warnings: { detail: Record<string, unknown>; event: string }[];

beforeEach(async () => {
	database = await openTestDatabase();
	announced = [];
	warnings = [];

	ctx = {
		announce: {
			...silentAnnouncer,
			toUser: (did: string, frame: ServerFrame) => {
				return announced.push({ did, frame });
			},
		},
		config: { PUBLIC_URL: "https://appview.test" },
		database,
		log: {
			warn: (detail: Record<string, unknown>, event: string) => {
				return warnings.push({ detail, event });
			},
		},
		identity: {
			resolveDid: async () => null,
			resolveVerifiedHandle: async () => null,
			resolveVerifiedHandles: async () => new Map(),
		},
	} as unknown as AppContext;

	await database.db.insert(database.tables.members).values([
		{
			community: COMMUNITY,
			did: ADMIN,
			roles: ["owner"],
			joinedAt: NOW,
			nickname: null,
		},
		{
			community: COMMUNITY,
			did: MEMBER,
			roles: ["member"],
			joinedAt: NOW,
			nickname: "Robin",
		},
		{
			community: "did:plc:elsewherexxxxxxxxxxxxxxxxxxx",
			did: OTHER,
			roles: [],
			joinedAt: NOW,
			nickname: null,
		},
	]);
});

afterEach(async () => {
	await database.destroy();
});

describe("announceMigratedMembers", () => {
	it("sends a join to every migrated member except the requester", async () => {
		await announceMigratedMembers(ctx, COMMUNITY, ADMIN);

		expect(announced.map((entry) => entry.did)).toEqual([MEMBER]);

		expect(announced[0]?.frame).toMatchObject({
			$type: "social.colibri.beta.sync.defs#memberEvent",
			event: "join",
			community: COMMUNITY,
			member: {
				actor: { did: MEMBER },
				roles: ["member"],
				joinedAt: NOW,
				nickname: "Robin",
			},
		});

		expect(warnings).toEqual([]);
	});

	it("logs and returns when the member lookup fails", async () => {
		await database.destroy();

		await expect(announceMigratedMembers(ctx, COMMUNITY, ADMIN)).resolves.toBeUndefined();

		expect(announced).toEqual([]);
		expect(warnings.map((entry) => entry.event)).toEqual(["migration.joinAnnounceFailed"]);

		database = await openTestDatabase();
	});
});

describe("MigrationJobs.all", () => {
	it("returns the jobs that exist among the given communities", async () => {
		await database.db.insert(database.tables.communityMigrations).values({
			community: COMMUNITY,
			requestedBy: ADMIN,
			state: "running",
			step: "members",
			startedAt: NOW,
			updatedAt: NOW,
		});

		const found = await migrationJobs(ctx).all([COMMUNITY, OTHER]);

		expect([...found.keys()]).toEqual([COMMUNITY]);
		expect(found.get(COMMUNITY)?.state).toBe("running");
	});

	it("returns nothing for no communities", async () => {
		expect((await migrationJobs(ctx).all([])).size).toBe(0);
	});
});
