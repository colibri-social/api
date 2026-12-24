import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { COLLECTIONS, channelSpace } from "@colibri-social/lexicons";
import { tidAt, tidPlus, tidWithTimeOf } from "@colibri-social/space";
import { asc } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyChange, type SpaceChange } from "./apply.js";
import type { ProjectionDeps } from "./context.js";
import { movedPlacements, receivedPlacement } from "./placement.js";

const COMMUNITY = "did:plc:2hnjxkqm6bpuvvpjbztkxxxx";
const MEMBER = "did:plc:7fkdlwjqmzcuvvpjbztkyyyy";
const OTHER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const CHANNEL = channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkchannel1");
const NOW = "2026-08-23T00:00:00.000Z";

let database: TestDatabase;
let deps: ProjectionDeps;
let skipped: string[];

const message = (
	author: string,
	rkey: string,
	options: { rev?: string; text?: string; parent?: { did: string; rkey: string } } = {},
): SpaceChange => {
	return {
		space: CHANNEL,
		author,
		puts: [
			{
				collection: COLLECTIONS.message,
				rkey,
				cid: "bafytest",
				...(options.rev ? { rev: options.rev } : {}),
				value: {
					$type: COLLECTIONS.message,
					text: options.text ?? "hello",
					createdAt: "2026-08-22T12:00:00.000Z",
					...(options.parent ? { parent: options.parent } : {}),
				},
			},
		],
		deletes: [],
	};
};

const placementRecord = (
	author: string,
	placement: string,
	subject: { did: string; rkey: string },
): SpaceChange => {
	return {
		space: CHANNEL,
		author,
		puts: [
			{
				collection: COLLECTIONS.messagePlacement,
				rkey: placement,
				cid: "bafytest",
				value: { $type: COLLECTIONS.messagePlacement, subject },
			},
		],
		deletes: [],
	};
};

const placements = async () => {
	const rows = await database.db
		.select({ rkey: database.tables.messages.rkey, placement: database.tables.messages.placement })
		.from(database.tables.messages)
		.orderBy(asc(database.tables.messages.placement));

	return rows;
};

beforeEach(async () => {
	database = await openTestDatabase();
	skipped = [];

	deps = {
		db: database.db,
		tables: database.tables,
		now: () => NOW,
		onSkipped: (_ref, reason) => skipped.push(reason),
	};
});

afterEach(async () => {
	await database.destroy();
});

describe("receivedPlacement", () => {
	it("takes the time of the commit and the clock of the key", () => {
		const rkey = tidAt("2026-08-22T12:00:00.000Z", "key");
		const rev = tidAt("2026-08-22T12:00:40.000Z", "rev");

		expect(receivedPlacement(rkey, rev)).toBe(tidWithTimeOf(rev, rkey));
	});

	it("keeps the key when the commit is far from it, as after an edit", () => {
		const rkey = tidAt("2026-08-22T12:00:00.000Z", "key");
		const rev = tidAt("2026-08-22T13:00:00.000Z", "rev");

		expect(receivedPlacement(rkey, rev)).toBe(rkey);
	});

	it("keeps the key without a commit", () => {
		const rkey = tidAt("2026-08-22T12:00:00.000Z", "key");

		expect(receivedPlacement(rkey, undefined)).toBe(rkey);
	});
});

describe("movedPlacements", () => {
	it("places a move's messages at its batch in their source order", () => {
		const batch = tidAt("2026-08-22T14:00:00.000Z", "batch");

		const placed = movedPlacements([
			{ source: CHANNEL, author: MEMBER, rkey: "b", batch, placement: "3lkb" },
			{ source: CHANNEL, author: MEMBER, rkey: "a", batch, placement: "3lka" },
		]);

		expect(placed.get(`${CHANNEL} ${MEMBER} a`)).toBe(batch);
		expect(placed.get(`${CHANNEL} ${MEMBER} b`)).toBe(tidPlus(batch, 1));
	});
});

describe("message placement", () => {
	it("sorts a message by its commit when the sender's clock runs behind", async () => {
		const parent = tidAt("2026-08-22T12:00:44.000Z", "parent");
		const parentRev = tidAt("2026-08-22T12:00:45.000Z", "parent-rev");
		const reply = tidAt("2026-08-22T12:00:09.000Z", "reply");
		const replyRev = tidAt("2026-08-22T12:00:50.000Z", "reply-rev");

		await applyChange(deps, message(OTHER, parent, { rev: parentRev }));

		await applyChange(
			deps,
			message(MEMBER, reply, { rev: replyRev, parent: { did: OTHER, rkey: parent } }),
		);

		expect((await placements()).map((row) => row.rkey)).toEqual([parent, reply]);
	});

	it("places a reply directly below a parent whose placement is later", async () => {
		const parent = tidAt("2026-08-22T12:00:44.000Z", "parent");
		const reply = tidAt("2026-08-22T12:00:09.000Z", "reply");

		await applyChange(deps, message(OTHER, parent));
		await applyChange(deps, message(MEMBER, reply, { parent: { did: OTHER, rkey: parent } }));

		const rows = await placements();

		expect(rows.map((row) => row.rkey)).toEqual([parent, reply]);
		expect(rows[1]?.placement).toBe(tidPlus(parent, 1));
	});

	it("moves a reply indexed before its parent below it once the parent arrives", async () => {
		const parent = tidAt("2026-08-22T12:00:44.000Z", "parent");
		const reply = tidAt("2026-08-22T12:00:09.000Z", "reply");

		await applyChange(deps, message(MEMBER, reply, { parent: { did: OTHER, rkey: parent } }));
		await applyChange(deps, message(OTHER, parent));

		expect((await placements()).map((row) => row.rkey)).toEqual([parent, reply]);
	});

	it("keeps a message's placement when it is edited", async () => {
		const rkey = tidAt("2026-08-22T12:00:00.000Z", "edited");
		const rev = tidAt("2026-08-22T12:00:30.000Z", "rev");
		const later = tidAt("2026-08-22T12:05:00.000Z", "later");

		await applyChange(deps, message(MEMBER, rkey, { rev }));
		await applyChange(deps, message(MEMBER, rkey, { rev: later, text: "edited" }));

		expect((await placements())[0]?.placement).toBe(tidWithTimeOf(rev, rkey));
	});

	it("keeps a message's placement when the edit names its own time", async () => {
		const rkey = tidAt("2026-08-22T12:00:00.000Z", "edited");
		const rev = tidAt("2026-08-22T12:00:30.000Z", "rev");
		const later = tidAt("2026-08-22T12:05:00.000Z", "later");
		const edit = message(MEMBER, rkey, { rev: later, text: "edited" });

		for (const entry of edit.puts) entry.value.updatedAt = "2026-08-22T12:05:00.000Z";

		await applyChange(deps, message(MEMBER, rkey, { rev }));
		await applyChange(deps, edit);

		expect((await placements())[0]?.placement).toBe(tidWithTimeOf(rev, rkey));
	});

	it("takes the placement the community recorded for a message", async () => {
		const rkey = tidAt("2026-08-22T12:00:00.000Z", "recorded");
		const recorded = tidAt("2026-08-22T12:01:00.000Z", "placement");

		await applyChange(deps, message(MEMBER, rkey));
		await applyChange(deps, placementRecord(COMMUNITY, recorded, { did: MEMBER, rkey }));

		expect((await placements())[0]?.placement).toBe(recorded);
	});

	it("applies a placement recorded before the message arrives", async () => {
		const rkey = tidAt("2026-08-22T12:00:00.000Z", "early");
		const recorded = tidAt("2026-08-22T12:01:00.000Z", "placement");

		await applyChange(deps, placementRecord(COMMUNITY, recorded, { did: MEMBER, rkey }));
		await applyChange(deps, message(MEMBER, rkey));

		expect((await placements())[0]?.placement).toBe(recorded);
	});

	it("refuses a placement record from anyone but the community", async () => {
		const rkey = tidAt("2026-08-22T12:00:00.000Z", "member");
		const forged = tidAt("2026-08-22T12:09:00.000Z", "forged");

		await applyChange(deps, message(MEMBER, rkey));
		await applyChange(deps, placementRecord(MEMBER, forged, { did: MEMBER, rkey }));

		expect((await placements())[0]?.placement).toBe(rkey);
		expect(skipped).toContain("collection may only be written by the space authority");
	});

	it("rebuilds the same order from the records on a fresh index", async () => {
		const first = tidAt("2026-08-22T12:00:30.000Z", "first");
		const second = tidAt("2026-08-22T12:00:00.000Z", "second");
		const firstPlacement = tidAt("2026-08-22T12:00:31.000Z", "first-placement");
		const secondPlacement = tidAt("2026-08-22T12:00:40.000Z", "second-placement");

		const changes = [
			message(MEMBER, first),
			message(OTHER, second),
			placementRecord(COMMUNITY, firstPlacement, { did: MEMBER, rkey: first }),
			placementRecord(COMMUNITY, secondPlacement, { did: OTHER, rkey: second }),
		];

		for (const change of changes) await applyChange(deps, change);

		const original = await placements();

		await database.destroy();
		database = await openTestDatabase();
		deps = { ...deps, db: database.db, tables: database.tables };

		for (const change of [...changes].reverse()) await applyChange(deps, change);

		expect(await placements()).toEqual(original);
		expect(original.map((row) => row.rkey)).toEqual([first, second]);
	});
});
