import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { communitySpaces } from "@colibri-social/lexicons";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommunityLoader } from "./loader.js";
import type { Membership } from "./membership.js";
import { type HiddenMessages, Moderation } from "./moderation.js";
import type { CommunityWriter, SpaceRecordWrite } from "./writes.js";

type ManyWrite = {
	community: string;
	space: string;
	writes: SpaceRecordWrite[];
};

const COMMUNITY = "did:plc:community";
const OTHER_COMMUNITY = "did:plc:other";
const MEMBER = "did:plc:member";
const BYSTANDER = "did:plc:bystander";
const NOW = new Date("2026-08-23T12:00:00.000Z");
const GENERAL = "at:space/did:plc:community/social.colibri.beta.channel.text/general";
const RANDOM = "at:space/did:plc:community/social.colibri.beta.channel.text/random";
const ELSEWHERE = "at:space/did:plc:other/social.colibri.beta.channel.text/general";

let database: TestDatabase;
let moderation: Moderation;
let batches: ManyWrite[];

const fakeWriter = (): CommunityWriter => {
	const writer = {
		spaces: (community: string) => communitySpaces(community),
		putMany: async (community: string, space: string, writes: SpaceRecordWrite[]) => {
			batches.push({ community, space, writes });

			return writes.map((write) => ({
				uri: `at://${community}/${write.collection}/${write.rkey}`,
				rkey: write.rkey,
			}));
		},
	};

	return writer as unknown as CommunityWriter;
};

const hoursAgo = (hours: number) => {
	return new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();
};

const addMessage = (
	rkey: string,
	options: {
		space?: string;
		author?: string;
		community?: string;
		createdAt?: string;
		indexedAt?: string;
	} = {},
) => {
	const createdAt = options.createdAt ?? hoursAgo(0.5);

	return database.db.insert(database.tables.messages).values({
		space: options.space ?? GENERAL,
		author: options.author ?? MEMBER,
		rkey,
		placement: rkey,
		community: options.community ?? COMMUNITY,
		text: rkey,
		createdAt,
		indexedAt: options.indexedAt ?? createdAt,
	});
};

const addHiddenLabel = (rkey: string, negated = false) => {
	return database.db.insert(database.tables.labels).values({
		space: GENERAL,
		src: COMMUNITY,
		rkey: `label-${rkey}`,
		subjectDid: MEMBER,
		subjectCollection: "social.colibri.beta.message",
		subjectRkey: rkey,
		val: "hidden",
		scope: null,
		negated,
		reason: null,
		createdAt: NOW.toISOString(),
	});
};

const hiddenRkeys = () => {
	return batches
		.flatMap((batch) => batch.writes)
		.map((write) => (write.record.subject as { rkey: string }).rkey)
		.sort();
};

beforeEach(async () => {
	database = await openTestDatabase();
	batches = [];

	moderation = new Moderation({
		db: database.db,
		tables: database.tables,
		loader: new CommunityLoader({ db: database.db, tables: database.tables }),
		writer: fakeWriter(),
		membership: {} as Membership,
		now: () => NOW,
	});
});

afterEach(async () => {
	await database.destroy();
});

describe("hiding a member's messages", () => {
	it("writes a hidden label into the space of every message", async () => {
		await addMessage("a");
		await addMessage("b", { space: RANDOM, createdAt: hoursAgo(24 * 30) });

		const count = await moderation.hideMessagesOf(COMMUNITY, MEMBER, "all");

		expect(count).toBe(2);
		expect(batches.map((batch) => batch.space).sort()).toEqual([GENERAL, RANDOM].sort());

		expect(batches[0]?.writes[0]).toMatchObject({
			collection: "social.colibri.beta.label",
			record: {
				val: "hidden",
				subject: { did: MEMBER, collection: "social.colibri.beta.message" },
			},
		});
	});

	it("only hides messages inside the window", async () => {
		await addMessage("recent", { createdAt: hoursAgo(0.5) });
		await addMessage("yesterday", { createdAt: hoursAgo(20) });
		await addMessage("old", { createdAt: hoursAgo(48) });

		await moderation.hideMessagesOf(COMMUNITY, MEMBER, "lastDay");

		expect(hiddenRkeys()).toEqual(["recent", "yesterday"]);
	});

	it("counts a backdated message by when it was indexed", async () => {
		await addMessage("backdated", {
			createdAt: hoursAgo(24 * 365),
			indexedAt: hoursAgo(0.5),
		});

		await moderation.hideMessagesOf(COMMUNITY, MEMBER, "lastHour");

		expect(hiddenRkeys()).toEqual(["backdated"]);
	});

	it("skips messages that are already hidden", async () => {
		await addMessage("hidden");
		await addMessage("retracted");
		await addMessage("visible");
		await addHiddenLabel("hidden");
		await addHiddenLabel("retracted", true);

		await moderation.hideMessagesOf(COMMUNITY, MEMBER, "all");

		expect(hiddenRkeys()).toEqual(["retracted", "visible"]);
	});

	it("leaves other members and other communities alone", async () => {
		await addMessage("mine");
		await addMessage("theirs", { author: BYSTANDER });

		await addMessage("elsewhere", {
			space: ELSEWHERE,
			community: OTHER_COMMUNITY,
		});

		await moderation.hideMessagesOf(COMMUNITY, MEMBER, "all");

		expect(hiddenRkeys()).toEqual(["mine"]);
	});

	it("splits a long history into batches of 200 and reports each one", async () => {
		for (let index = 0; index < 450; index++) {
			await addMessage(`m${String(index).padStart(3, "0")}`);
		}

		const reported: HiddenMessages[] = [];

		const count = await moderation.hideMessagesOf(COMMUNITY, MEMBER, "all", (hidden) =>
			reported.push(hidden),
		);

		expect(count).toBe(450);
		expect(batches.map((batch) => batch.writes.length)).toEqual([200, 200, 50]);
		expect(reported.map((hidden) => hidden.subjects.length)).toEqual([200, 200, 50]);
	});

	it("writes nothing for a member without messages", async () => {
		expect(await moderation.hideMessagesOf(COMMUNITY, MEMBER, "all")).toBe(0);
		expect(batches).toEqual([]);
	});
});
