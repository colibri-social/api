import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { channelSpace } from "@colibri-social/lexicons";
import { tidAt } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyChange, type SpaceChange } from "./apply.js";
import type { BurstHit, BurstLimits } from "./burst.js";
import type { ProjectionDeps, RecordRef } from "./context.js";

const COMMUNITY = "did:plc:2hnjxkqm6bpuvvpjbztkxxxx";
const OTHER_COMMUNITY = "did:plc:3hnjxkqm6bpuvvpjbztkzzzz";
const MEMBER = "did:plc:7fkdlwjqmzcuvvpjbztkyyyy";
const TEXT = "social.colibri.beta.channel.text";
const CHANNEL = channelSpace(COMMUNITY, TEXT, "3lkchannel1");
const SECOND_CHANNEL = channelSpace(COMMUNITY, TEXT, "3lkchannel2");
const THIRD_CHANNEL = channelSpace(COMMUNITY, TEXT, "3lkchannel3");
const FOREIGN_CHANNEL = channelSpace(OTHER_COMMUNITY, TEXT, "3lkchannel1");
const START = Date.parse("2026-08-23T00:00:00.000Z");
const NOW = new Date(START + 60 * 60 * 1000).toISOString();

const LIMITS: BurstLimits = {
	messages: [{ ms: 1000, channel: 2, space: 3, global: 4 }],
	reactions: [{ ms: 1000, channel: 3, space: 5, global: 7 }],
};

let database: TestDatabase;
let deps: ProjectionDeps;
let skipped: Array<{ ref: RecordRef; reason: string }>;
let hits: Array<{ ref: RecordRef; hit: BurstHit }>;

const keyAt = (offsetMs: number, seed: string) => {
	return tidAt(new Date(START + offsetMs).toISOString(), seed);
};

const message = (space: string, author: string, rkey: string): SpaceChange => {
	return {
		space,
		author,
		puts: [
			{
				collection: "social.colibri.beta.message",
				rkey,
				cid: "bafytest",
				value: {
					$type: "social.colibri.beta.message",
					text: "hi",
					createdAt: new Date(START).toISOString(),
				},
			},
		],
		deletes: [],
	};
};

const reaction = (space: string, rkey: string, emoji: string): SpaceChange => {
	return {
		space,
		author: MEMBER,
		puts: [
			{
				collection: "social.colibri.beta.reaction",
				rkey,
				cid: "bafytest",
				value: {
					$type: "social.colibri.beta.reaction",
					emoji,
					target: { did: MEMBER, rkey: "3mry5ybrkzc22" },
				},
			},
		],
		deletes: [],
	};
};

const sendAll = async (changes: SpaceChange[]) => {
	for (const change of changes) await applyChange(deps, change);
};

const messageKeys = async () => {
	const rows = await database.db.select().from(database.tables.messages);

	return rows.map((row) => row.rkey).sort();
};

beforeEach(async () => {
	database = await openTestDatabase();
	skipped = [];
	hits = [];

	deps = {
		db: database.db,
		tables: database.tables,
		now: () => NOW,
		admit: async () => null,
		burstLimits: LIMITS,
		onSkipped: (ref, reason) => skipped.push({ ref, reason }),
		onRateLimited: (ref, hit) => hits.push({ ref, hit }),
	};
});

afterEach(async () => {
	await database.destroy();
});

describe("burst limits", () => {
	it("refuses a message over the channel limit and reports when the window frees", async () => {
		const keys = [keyAt(0, "a"), keyAt(100, "b"), keyAt(200, "c")];

		await sendAll(keys.map((key) => message(CHANNEL, MEMBER, key)));

		expect(await messageKeys()).toEqual(keys.slice(0, 2).sort());
		expect(skipped.map((entry) => entry.reason)).toEqual(["rate limited: 2 per 1s in channel"]);

		expect(hits[0]?.hit).toEqual({
			scope: "channel",
			windowMs: 1000,
			limit: 2,
			freesAt: START + 1000,
		});
	});

	it("admits a message once the window has passed", async () => {
		const keys = [keyAt(0, "a"), keyAt(100, "b"), keyAt(1200, "c")];

		await sendAll(keys.map((key) => message(CHANNEL, MEMBER, key)));

		expect(await messageKeys()).toEqual(keys.sort());
		expect(skipped).toEqual([]);
	});

	it("counts messages across the channels of one Space", async () => {
		await sendAll([
			message(CHANNEL, MEMBER, keyAt(0, "a")),
			message(SECOND_CHANNEL, MEMBER, keyAt(100, "b")),
			message(THIRD_CHANNEL, MEMBER, keyAt(200, "c")),
			message(THIRD_CHANNEL, MEMBER, keyAt(300, "d")),
		]);

		expect(await messageKeys()).toHaveLength(3);
		expect(hits[0]?.hit.scope).toBe("space");
	});

	it("counts messages across every Space for the global limit", async () => {
		await sendAll([
			message(CHANNEL, MEMBER, keyAt(0, "a")),
			message(SECOND_CHANNEL, MEMBER, keyAt(100, "b")),
			message(FOREIGN_CHANNEL, MEMBER, keyAt(200, "c")),
			message(FOREIGN_CHANNEL, MEMBER, keyAt(300, "d")),
			message(THIRD_CHANNEL, MEMBER, keyAt(400, "e")),
		]);

		expect(await messageKeys()).toHaveLength(4);
		expect(hits[0]?.hit.scope).toBe("global");
	});

	it("keeps a refused message refused when it arrives again", async () => {
		const keys = [keyAt(0, "a"), keyAt(100, "b"), keyAt(200, "c")];

		await sendAll(keys.map((key) => message(CHANNEL, MEMBER, key)));
		await database.db.delete(database.tables.messages);
		await applyChange(deps, message(CHANNEL, MEMBER, keys[2] as string));

		expect(await messageKeys()).toEqual([]);
		expect(skipped.at(-1)?.reason).toBe("rate limited: 2 per 1s in channel");
	});

	it("lets an edit of a stored message through", async () => {
		const keys = [keyAt(0, "a"), keyAt(100, "b"), keyAt(200, "c")];

		await sendAll(keys.slice(0, 2).map((key) => message(CHANNEL, MEMBER, key)));
		await sendAll([message(CHANNEL, MEMBER, keys[2] as string)]);
		await sendAll([message(CHANNEL, MEMBER, keys[1] as string)]);

		expect(skipped).toHaveLength(1);
	});

	it("never limits records the community writes", async () => {
		const keys = [keyAt(0, "a"), keyAt(100, "b"), keyAt(200, "c")];

		await sendAll(keys.map((key) => message(CHANNEL, COMMUNITY, key)));

		expect(await messageKeys()).toHaveLength(3);
	});

	it("counts reactions apart from messages", async () => {
		await sendAll([
			message(CHANNEL, MEMBER, keyAt(0, "a")),
			message(CHANNEL, MEMBER, keyAt(50, "b")),
			reaction(CHANNEL, keyAt(100, "c"), "👍"),
			reaction(CHANNEL, keyAt(150, "d"), "🎉"),
			reaction(CHANNEL, keyAt(200, "e"), "🔥"),
			reaction(CHANNEL, keyAt(250, "f"), "👀"),
		]);

		const reactions = await database.db.select().from(database.tables.reactions);

		expect(reactions).toHaveLength(3);
		expect(hits.map((entry) => entry.ref.collection)).toEqual(["social.colibri.beta.reaction"]);
	});

	it("checks nothing without limits", async () => {
		deps = { ...deps, burstLimits: undefined };

		const keys = [keyAt(0, "a"), keyAt(100, "b"), keyAt(200, "c")];

		await sendAll(keys.map((key) => message(CHANNEL, MEMBER, key)));

		expect(await messageKeys()).toHaveLength(3);
	});
});
