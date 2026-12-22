import {
	type NotificationLevel,
	openTestDatabase,
	type TestDatabase,
} from "@colibri-social/appview-db";
import { channelSpace } from "@colibri-social/lexicons";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { plainMessageAudience } from "./audience.js";

const COMMUNITY = "did:plc:community0000000000000000";
const OTHER_COMMUNITY = "did:plc:othercommunity00000000000";
const NOW = "2026-12-22T00:00:00.000Z";

let database: TestDatabase;

const member = async (
	did: string,
	levels: { global?: NotificationLevel; here?: NotificationLevel; other?: NotificationLevel } = {},
	community = COMMUNITY,
) => {
	const { actorSettings, members, spaceNotifications } = database.tables;

	await database.db.insert(members).values({
		community,
		did,
		roles: [],
		joinedAt: NOW,
	});

	if (levels.global) {
		await database.db.insert(actorSettings).values({ did, notificationLevel: levels.global });
	}

	if (levels.here) {
		await database.db
			.insert(spaceNotifications)
			.values({ did, community: COMMUNITY, level: levels.here });
	}

	if (levels.other) {
		await database.db
			.insert(spaceNotifications)
			.values({ did, community: OTHER_COMMUNITY, level: levels.other });
	}
};

const audience = async () => {
	const dids = await plainMessageAudience(
		{
			db: database.db,
			tables: database.tables,
			now: () => NOW,
			mayRead: async () => true,
		},
		{
			space: channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkchannel1"),
			community: COMMUNITY,
			author: "did:plc:author",
			rkey: "3lkmsg1",
			facets: null,
			parentAuthor: null,
			parentRkey: null,
		},
	);

	return dids.sort();
};

beforeEach(async () => {
	database = await openTestDatabase();
});

afterEach(async () => {
	await database.destroy();
});

describe("the audience of a plain message in a channel", () => {
	it("holds the members who want every message, each once", async () => {
		await member("did:plc:both", { global: "all", here: "all" });
		await member("did:plc:everywhere", { global: "all" });
		await member("did:plc:here", { global: "nothing", here: "all" });

		expect(await audience()).toEqual(["did:plc:both", "did:plc:everywhere", "did:plc:here"]);
	});

	it("leaves out members who never asked for every message here", async () => {
		await member("did:plc:default");
		await member("did:plc:mentions", { global: "mentionsAndReplies" });
		await member("did:plc:nothing", { here: "nothing" });
		await member("did:plc:otherspace", { other: "all" });

		expect(await audience()).toEqual([]);
	});

	it("leaves out people who are not members", async () => {
		await member("did:plc:stranger", { global: "all" }, OTHER_COMMUNITY);

		expect(await audience()).toEqual([]);
	});
});
