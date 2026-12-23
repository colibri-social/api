import { openTestDatabase } from "@colibri-social/appview-db";
import { COLLECTIONS } from "@colibri-social/lexicons";
import { XrpcError } from "@colibri-social/space";
import { describe, expect, it, vi } from "vitest";
import type { CommunityCredentials } from "./credentials.js";
import { CommunityWriter } from "./writes.js";

const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
const OTHER = "did:plc:otherxxxxxxxxxxxxxxxxxxxxxxx";

const limitedPds = (retryAfterSeconds: number | null) => {
	return {
		uploadBlob: vi.fn(async () => {
			throw new XrpcError(
				429,
				"RateLimitExceeded",
				"Rate Limit Exceeded",
				"uploadBlob",
				retryAfterSeconds,
			);
		}),
	};
};

const writerFor = (pds: object, clock: { now: number }) => {
	const credentials = {
		connect: async () => ({ pds, session: {} }),
	} as unknown as CommunityCredentials;

	return new CommunityWriter({ credentials, now: () => clock.now });
};

describe("CommunityWriter rate limits", () => {
	it("stops calling a host that rate limited the community until the hint passes", async () => {
		const clock = { now: 1_000_000 };
		const pds = limitedPds(30);
		const writer = writerFor(pds, clock);

		const upload = () => {
			return writer.uploadBlob(COMMUNITY, new Uint8Array([1]), "image/png");
		};

		await expect(upload()).rejects.toMatchObject({ status: 429, retryAfterSeconds: 30 });

		clock.now += 10_000;

		await expect(upload()).rejects.toMatchObject({ status: 429, retryAfterSeconds: 20 });
		expect(pds.uploadBlob).toHaveBeenCalledOnce();

		clock.now += 20_000;

		await expect(upload()).rejects.toMatchObject({ status: 429 });
		expect(pds.uploadBlob).toHaveBeenCalledTimes(2);
	});

	it("pauses only the community the host limited", async () => {
		const clock = { now: 1_000_000 };
		const pds = limitedPds(null);
		const writer = writerFor(pds, clock);

		await expect(writer.uploadBlob(COMMUNITY, new Uint8Array([1]), "image/png")).rejects.toThrow();
		await expect(writer.uploadBlob(OTHER, new Uint8Array([1]), "image/png")).rejects.toThrow();

		expect(pds.uploadBlob).toHaveBeenCalledTimes(2);
	});
});

describe("CommunityWriter.put", () => {
	it("stores the record right away, unless the caller leaves that to sync", async () => {
		const database = await openTestDatabase();
		const { db, tables } = database;

		const pds = {
			putRecord: vi.fn(async (_session: unknown, write: { rkey: string }) => {
				return { uri: `at://${COMMUNITY}/x/${write.rkey}`, cid: `bafy${write.rkey}` };
			}),
		};

		const credentials = {
			connect: async () => ({ pds, session: {} }),
		} as unknown as CommunityCredentials;

		const projections = { db, tables, now: () => "2026-08-23T00:00:00.000Z" };

		const writer = new CommunityWriter({
			credentials,
			mirror: { db, tables, projections },
		});

		const placement = (rkey: string) => {
			return {
				space: `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3lkchannel1`,
				collection: COLLECTIONS.messagePlacement,
				rkey,
				record: {
					$type: COLLECTIONS.messagePlacement,
					subject: { did: OTHER, rkey },
				},
			};
		};

		try {
			await writer.put(COMMUNITY, placement("3mry5ybrlyk22"));
			await writer.put(COMMUNITY, placement("3mry5ybrlyk23"), { mirror: false });

			const records = await db.select({ rkey: tables.records.rkey }).from(tables.records);
			const placements = await db.select().from(tables.messagePlacements);

			expect(pds.putRecord).toHaveBeenCalledTimes(2);
			expect(records).toEqual([{ rkey: "3mry5ybrlyk22" }]);
			expect(placements.map((row) => row.placement)).toEqual(["3mry5ybrlyk22"]);
		} finally {
			await database.destroy();
		}
	});
});

describe("CommunityWriter.putMany", () => {
	const SPACE =
		"at:space/did:plc:communityxxxxxxxxxxxxxxxxxxx/social.colibri.beta.channel.text/3lk";

	const write = (rkey: string) => {
		return {
			collection: "social.colibri.beta.message",
			rkey,
			record: { text: rkey },
		};
	};

	it("sends every write in one applyWrites call", async () => {
		const pds = {
			applyWrites: vi.fn(async (_session: unknown, params: { writes: { rkey: string }[] }) =>
				params.writes.map((entry) => ({
					$type: "com.atproto.space.applyWrites#createResult",
					uri: `at://${COMMUNITY}/x/${entry.rkey}`,
					cid: `bafy${entry.rkey}`,
				})),
			),
		};

		const writer = writerFor(pds, { now: 0 });
		const written = await writer.putMany(COMMUNITY, SPACE, [write("a"), write("b")]);

		expect(pds.applyWrites).toHaveBeenCalledOnce();
		expect(written.map((entry) => entry.rkey)).toEqual(["a", "b"]);
	});

	it("fails when the host leaves a write out of its answer", async () => {
		const pds = { applyWrites: vi.fn(async () => []) };
		const writer = writerFor(pds, { now: 0 });

		await expect(writer.putMany(COMMUNITY, SPACE, [write("a")])).rejects.toMatchObject({
			status: 502,
		});
	});

	it("skips the host for an empty batch", async () => {
		const pds = { applyWrites: vi.fn() };
		const writer = writerFor(pds, { now: 0 });

		expect(await writer.putMany(COMMUNITY, SPACE, [])).toEqual([]);
		expect(pds.applyWrites).not.toHaveBeenCalled();
	});
});

describe("CommunityWriter.withRecord", () => {
	const PROFILE = {
		space: "at:space/did:plc:communityxxxxxxxxxxxxxxxxxxx/social.colibri.beta.community/self",
		collection: "social.colibri.beta.community",
		rkey: "self",
	};

	const writer = () => {
		return writerFor({}, { now: 0 });
	};

	it("runs work on the same record one at a time, in order", async () => {
		const subject = writer();
		const events: string[] = [];

		const step = (name: string, ms: number) => {
			return subject.withRecord(COMMUNITY, PROFILE, async () => {
				events.push(`${name} start`);
				await new Promise((resolve) => setTimeout(resolve, ms));
				events.push(`${name} end`);
			});
		};

		await Promise.all([step("a", 20), step("b", 1)]);

		expect(events).toEqual(["a start", "a end", "b start", "b end"]);
	});

	it("keeps going after a failed turn", async () => {
		const subject = writer();

		const failing = subject.withRecord(COMMUNITY, PROFILE, async () => {
			throw new Error("upstream failed");
		});

		const next = subject.withRecord(COMMUNITY, PROFILE, async () => "written");

		await expect(failing).rejects.toThrow("upstream failed");
		await expect(next).resolves.toBe("written");
	});

	it("runs work on different communities side by side", async () => {
		const subject = writer();
		const events: string[] = [];

		const step = (community: string, ms: number) => {
			return subject.withRecord(community, PROFILE, async () => {
				events.push(`${community} start`);
				await new Promise((resolve) => setTimeout(resolve, ms));
				events.push(`${community} end`);
			});
		};

		await Promise.all([step(COMMUNITY, 20), step(OTHER, 1)]);

		expect(events.slice(0, 2)).toEqual([`${COMMUNITY} start`, `${OTHER} start`]);
	});
});
