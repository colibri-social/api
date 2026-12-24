import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { channelSpace, SPACE_TYPES, threadSpace } from "@colibri-social/lexicons";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommunityLoader, offeredDefaultsKey } from "./loader.js";
import { loadWriteStates } from "./write-states.js";

const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
const OTHER_COMMUNITY = "did:plc:otherxxxxxxxxxxxxxxxxxxxxxxx";
const MEMBER = "did:plc:memberxxxxxxxxxxxxxxxxxxxxxx";
const PLAIN_MEMBER = "did:plc:plainxxxxxxxxxxxxxxxxxxxxxxx";
const BANNED = "did:plc:bannedxxxxxxxxxxxxxxxxxxxxxx";
const OUTSIDER = "did:plc:outsiderxxxxxxxxxxxxxxxxxxxx";
const CHANNEL = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannel001");
const LOOSE_CHANNEL = channelSpace(COMMUNITY, SPACE_TYPES.channelVoice, "3lkchannel002");
const MISSING_CHANNEL = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannel009");
const THREAD = threadSpace(COMMUNITY, "3lkthread0001");
const NOW = "2026-09-24T00:00:00.000Z";

let database: TestDatabase;

const role = (community: string, rkey: string, position: number) => {
	return {
		community,
		rkey,
		name: rkey,
		position,
		permissions: ["message.send"],
		channelOverrides: [{ channel: CHANNEL, allow: [], deny: ["message.send"] }],
	};
};

const channel = (space: string, spaceType: string, category: string | null) => {
	return {
		space,
		community: COMMUNITY,
		spaceType,
		skey: space.split("/").at(-1) ?? "",
		name: "general",
		category,
		allowedRoles: ["helper"],
	};
};

const moderation = (rkey: string, action: "ban" | "unban" | "kick", subject: string) => {
	return {
		community: COMMUNITY,
		rkey,
		action,
		subject,
		createdBy: COMMUNITY,
		createdAt: NOW,
	};
};

beforeEach(async () => {
	database = await openTestDatabase();

	const { db, tables } = database;

	await db
		.insert(tables.roles)
		.values([
			role(COMMUNITY, "helper", 1),
			role(COMMUNITY, "admin", 9),
			role(COMMUNITY, "unheld", 5),
			role(OTHER_COMMUNITY, "helper", 3),
		]);

	await db.insert(tables.members).values([
		{ community: COMMUNITY, did: MEMBER, roles: ["helper", "admin"], joinedAt: NOW },
		{ community: COMMUNITY, did: PLAIN_MEMBER, roles: [], joinedAt: NOW, nickname: "Plain" },
		{ community: OTHER_COMMUNITY, did: OUTSIDER, roles: ["helper"], joinedAt: NOW },
	]);

	await db
		.insert(tables.moderationLog)
		.values([
			moderation("3lk0000000001", "ban", BANNED),
			moderation("3lk0000000002", "kick", BANNED),
			moderation("3lk0000000003", "ban", MEMBER),
			moderation("3lk0000000004", "unban", MEMBER),
		]);

	await db.insert(tables.serviceState).values({
		key: offeredDefaultsKey(COMMUNITY),
		value: JSON.stringify(["message.send"]),
		updatedAt: NOW,
	});

	await db.insert(tables.categories).values({
		community: COMMUNITY,
		rkey: "staff",
		name: "Staff",
		ownerOnly: true,
		visibleToRoles: ["admin"],
	});

	await db
		.insert(tables.channels)
		.values([
			channel(CHANNEL, SPACE_TYPES.channelText, "staff"),
			channel(LOOSE_CHANNEL, SPACE_TYPES.channelVoice, null),
		]);

	await db.insert(tables.threads).values({
		space: THREAD,
		community: COMMUNITY,
		channel: CHANNEL,
		skey: "3lkthread0001",
		name: "thread",
		createdBy: MEMBER,
		createdAt: NOW,
		locked: true,
		lastActivityAt: NOW,
		indexedAt: NOW,
	});
});

afterEach(() => database.destroy());

describe("loadWriteStates", () => {
	const targets = [
		[CHANNEL, SPACE_TYPES.channelText],
		[LOOSE_CHANNEL, SPACE_TYPES.channelVoice],
		[MISSING_CHANNEL, SPACE_TYPES.channelText],
		[THREAD, SPACE_TYPES.channelThread],
	] as const;

	const actors = [MEMBER, PLAIN_MEMBER, BANNED, OUTSIDER];

	const cases = targets.flatMap(([space, spaceType]) =>
		actors.map((actor) => ({ space, spaceType, actor })),
	);

	it.each(cases)("reads what the loader reads for $actor in $space", async (target) => {
		const { db, tables } = database;
		const loader = new CommunityLoader({ db, tables });
		const states = await loadWriteStates(db, tables, { ...target, community: COMMUNITY });

		expect(states).toEqual({
			authz: await loader.authz(COMMUNITY, target.actor),
			...(await loader.spaceStates(target.space, target.spaceType)),
		});
	});
});
