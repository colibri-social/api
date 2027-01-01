import { tidAt, tidTime } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyChange, type SpaceChange } from "./apply.js";
import {
	COMMUNITY,
	closeProjectionFixture,
	database,
	deps,
	MEMBER,
	NOW,
	openProjectionFixture,
	put,
	skipped,
	TEXT_CHANNEL,
} from "./apply-test-helpers.js";

beforeEach(openProjectionFixture);
afterEach(closeProjectionFixture);

describe("bridged attribution", () => {
	const attribution = {
		registration: "3lkbridgeaaaa",
		platform: "chat",
		remoteId: "alice-1",
		name: "Alice",
	};

	it("keeps attribution on a message the community wrote", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.message", "3mry5ybrkzc22", {
				$type: "social.colibri.beta.message",
				text: "relayed",
				createdAt: NOW,
				bridged: attribution,
			}),
		);

		const [row] = await database.db.select().from(database.tables.messages);

		expect(row?.bridged).toEqual(attribution);
	});

	it("drops attribution a member put on their own message", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", "3mry5ybrkzc22", {
				$type: "social.colibri.beta.message",
				text: "pretending",
				createdAt: NOW,
				bridged: attribution,
			}),
		);

		const [row] = await database.db.select().from(database.tables.messages);

		expect(row?.bridged).toBeNull();
	});

	it("keys a community-written reaction by the remote person who reacted", async () => {
		for (const [rkey, remoteId] of [
			["3lkreact1", "alice-1"],
			["3lkreact2", "bob-1"],
		] as const) {
			await applyChange(
				deps,
				put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.reaction", rkey, {
					$type: "social.colibri.beta.reaction",
					emoji: "👍",
					target: { did: MEMBER, rkey: "3mry5ybrkzc22" },
					bridged: { ...attribution, remoteId },
				}),
			);
		}

		const rows = await database.db.select().from(database.tables.reactions);

		expect(rows.map((row) => row.bridgedFrom).sort()).toEqual([
			"3lkbridgeaaaa alice-1",
			"3lkbridgeaaaa bob-1",
		]);
	});

	it("stores the emoji record a custom reaction names", async () => {
		const customEmoji = {
			uri: `at://${MEMBER}/social.colibri.beta.emoji/3lkemoji1`,
			cid: "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm",
		};

		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.reaction", "3lkreact1", {
				$type: "social.colibri.beta.reaction",
				emoji: ":party:",
				target: { did: MEMBER, rkey: "3mry5ybrkzc22" },
				customEmoji,
			}),
		);

		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.reaction", "3lkreact2", {
				$type: "social.colibri.beta.reaction",
				emoji: "👍",
				target: { did: MEMBER, rkey: "3mry5ybrkzc22" },
			}),
		);

		const rows = await database.db.select().from(database.tables.reactions);
		const byRkey = new Map(rows.map((row) => [row.rkey, row.customEmoji]));

		expect(byRkey.get("3lkreact1")).toEqual(customEmoji);
		expect(byRkey.get("3lkreact2")).toBeNull();
	});
});

describe("two writers storing the same reaction", () => {
	const reaction = (rkey: string) => {
		return put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.reaction", rkey, {
			$type: "social.colibri.beta.reaction",
			emoji: "👍",
			target: { did: MEMBER, rkey: "3mry5ybrkzc22" },
		});
	};

	const loseToRival = async (): Promise<never> => {
		const { reactions } = database.tables;
		const [rival] = await database.db.select().from(reactions);

		if (!rival) throw new Error("the rival reaction is missing");

		await database.db.insert(reactions).values({ ...rival, rkey: "3lkreact2" });

		throw new Error("the second reaction was stored");
	};

	afterEach(() => vi.restoreAllMocks());

	it("tries again and keeps one reaction", async () => {
		await applyChange(deps, reaction("3lkreact1"));

		const transaction = vi.spyOn(database.db, "transaction").mockImplementationOnce(loseToRival);

		await applyChange(deps, reaction("3lkreact2"));

		const rows = await database.db.select().from(database.tables.reactions);

		expect(transaction).toHaveBeenCalledTimes(2);
		expect(rows.map((row) => row.rkey)).toEqual(["3lkreact2"]);
	});

	it("gives up after two more tries", async () => {
		await applyChange(deps, reaction("3lkreact1"));

		const transaction = vi.spyOn(database.db, "transaction").mockImplementation(loseToRival);

		await expect(applyChange(deps, reaction("3lkreact2"))).rejects.toThrow("Failed query");

		expect(transaction).toHaveBeenCalledTimes(3);
	});

	it("doesn't try again after another error", async () => {
		const transaction = vi
			.spyOn(database.db, "transaction")
			.mockRejectedValue(new Error("database went away"));

		await expect(applyChange(deps, reaction("3lkreact1"))).rejects.toThrow("database went away");

		expect(transaction).toHaveBeenCalledOnce();
	});

	it("stores a reaction inside a surrounding transaction", async () => {
		await database.db.transaction(async (tx) => {
			await applyChange({ ...deps, db: tx }, reaction("3lkreact1"));
			await applyChange({ ...deps, db: tx }, reaction("3lkreact2"));
		});

		const rows = await database.db.select().from(database.tables.reactions);

		expect(rows.map((row) => row.rkey)).toEqual(["3lkreact2"]);
	});
});

describe("message time window", () => {
	const hoursFromNow = (hours: number) => {
		return new Date(Date.parse(NOW) + hours * 60 * 60 * 1000).toISOString();
	};

	const live = (
		author: string,
		rkey: string,
		rev: string,
		value: Record<string, unknown> = {},
	): SpaceChange => {
		return {
			space: TEXT_CHANNEL,
			author,
			puts: [
				{
					collection: "social.colibri.beta.message",
					rkey,
					cid: "bafytest",
					rev,
					value: { $type: "social.colibri.beta.message", text: "hi", createdAt: NOW, ...value },
				},
			],
			deletes: [],
		};
	};

	const messageRows = () => {
		return database.db.select().from(database.tables.messages);
	};

	it("refuses a message whose record key is not a TID", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", "notatid", {
				$type: "social.colibri.beta.message",
				text: "hi",
				createdAt: NOW,
			}),
		);

		expect(await messageRows()).toHaveLength(0);
		expect(skipped[0]?.reason).toBe("message record key is not a TID");
	});

	it("refuses a message whose record key is more than 15 minutes ahead", async () => {
		await applyChange(
			deps,
			put(
				TEXT_CHANNEL,
				MEMBER,
				"social.colibri.beta.message",
				tidAt("2028-01-01T00:00:00.000Z", "a"),
				{
					$type: "social.colibri.beta.message",
					text: "from the future",
					createdAt: NOW,
				},
			),
		);

		expect(await messageRows()).toHaveLength(0);
		expect(skipped[0]?.reason).toBe("message record key is dated in the future");
	});

	it("accepts a record key a few minutes ahead of the server clock", async () => {
		const ahead = new Date(Date.parse(NOW) + 10 * 60 * 1000).toISOString();

		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", tidAt(ahead, "a"), {
				$type: "social.colibri.beta.message",
				text: "slightly fast clock",
				createdAt: ahead,
			}),
		);

		expect(skipped).toEqual([]);
		expect(await messageRows()).toHaveLength(1);
	});

	it("refuses a message whose createdAt is more than 15 minutes ahead", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", tidAt(NOW, "a"), {
				$type: "social.colibri.beta.message",
				text: "dated 2028",
				createdAt: "2028-01-01T00:00:00.000Z",
			}),
		);

		expect(await messageRows()).toHaveLength(0);
		expect(skipped[0]?.reason).toBe("message createdAt is in the future");
	});

	it("accepts an old record key for a message it already holds, as after a migration", async () => {
		const rkey = tidAt(hoursFromNow(-25), "a");

		await applyChange(deps, live(MEMBER, rkey, tidAt(hoursFromNow(-25), "rev")));
		await applyChange(deps, live(MEMBER, rkey, tidAt(NOW, "rev"), { text: "moved" }));

		expect(skipped).toEqual([]);
		expect((await messageRows()).map((row) => row.text)).toEqual(["moved"]);
	});

	it("refuses a live create whose record key is 25 hours older than its commit", async () => {
		await applyChange(deps, live(MEMBER, tidAt(hoursFromNow(-25), "a"), tidAt(NOW, "rev")));

		expect(await messageRows()).toHaveLength(0);
		expect(skipped[0]?.reason).toBe("message record key is more than a day older than its commit");
	});

	it("accepts a live create whose record key is 23 hours older than its commit", async () => {
		await applyChange(deps, live(MEMBER, tidAt(hoursFromNow(-23), "a"), tidAt(NOW, "rev")));

		expect(skipped).toEqual([]);
		expect(await messageRows()).toHaveLength(1);
	});

	it("accepts an old record key from a recovery snapshot that carries no rev", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", tidAt(hoursFromNow(-24 * 30), "a"), {
				$type: "social.colibri.beta.message",
				text: "from last month",
				createdAt: hoursFromNow(-24 * 30),
			}),
		);

		expect(skipped).toEqual([]);
		expect(await messageRows()).toHaveLength(1);
	});

	it("accepts an old bridge import the community wrote", async () => {
		const sent = hoursFromNow(-24 * 365);

		await applyChange(
			deps,
			live(COMMUNITY, tidAt(sent, "import"), tidAt(NOW, "rev"), {
				createdAt: sent,
				bridged: {
					registration: "3lkbridgeaaaa",
					platform: "chat",
					remoteId: "alice-1",
					name: "Alice",
					imported: true,
				},
			}),
		);

		expect(skipped).toEqual([]);
		expect(await messageRows()).toHaveLength(1);
	});

	it("applies the past bound to an import marker a member wrote themselves", async () => {
		const sent = hoursFromNow(-24 * 365);

		await applyChange(
			deps,
			live(MEMBER, tidAt(sent, "import"), tidAt(NOW, "rev"), {
				createdAt: sent,
				bridged: {
					registration: "3lkbridgeaaaa",
					platform: "chat",
					remoteId: "alice-1",
					name: "Alice",
					imported: true,
				},
			}),
		);

		expect(await messageRows()).toHaveLength(0);
		expect(skipped[0]?.reason).toBe("message record key is more than a day older than its commit");
	});

	it("refuses a future bridge import", async () => {
		const sent = "2028-01-01T00:00:00.000Z";

		await applyChange(
			deps,
			live(COMMUNITY, tidAt(sent, "import"), tidAt(NOW, "rev"), {
				createdAt: sent,
				bridged: {
					registration: "3lkbridgeaaaa",
					platform: "chat",
					remoteId: "alice-1",
					name: "Alice",
					imported: true,
				},
			}),
		);

		expect(await messageRows()).toHaveLength(0);
		expect(skipped[0]?.reason).toBe("message record key is dated in the future");
	});
});

describe("message edits written without updatedAt", () => {
	const RKEY = tidAt("2026-08-22T23:00:00.000Z", "edit");
	const EDIT_REV = tidAt("2026-08-22T23:30:00.000Z", "rev");
	const EDITED_AT = new Date(tidTime(EDIT_REV) as number).toISOString();

	const messagePut = (value: Record<string, unknown>, rev?: string): SpaceChange => {
		return {
			space: TEXT_CHANNEL,
			author: MEMBER,
			puts: [
				{
					collection: "social.colibri.beta.message",
					rkey: RKEY,
					cid: "bafytest",
					value: { $type: "social.colibri.beta.message", createdAt: NOW, ...value },
					...(rev ? { rev } : {}),
				},
			],
			deletes: [],
		};
	};

	const storedUpdatedAt = async () => {
		const [row] = await database.db
			.select({ updatedAt: database.tables.messages.updatedAt })
			.from(database.tables.messages)
			.where(eq(database.tables.messages.rkey, RKEY));

		return row?.updatedAt;
	};

	it("leaves a new message unedited", async () => {
		await applyChange(deps, messagePut({ text: "hello" }, EDIT_REV));

		expect(await storedUpdatedAt()).toBeNull();
	});

	it("marks a changed text as edited at the commit time", async () => {
		await applyChange(deps, messagePut({ text: "hello" }));
		await applyChange(deps, messagePut({ text: "hello there" }, EDIT_REV));

		expect(await storedUpdatedAt()).toBe(EDITED_AT);
	});

	it("falls back to the current time without a commit rev", async () => {
		await applyChange(deps, messagePut({ text: "hello" }));

		await applyChange(
			deps,
			messagePut({ text: "hello", suppressedEmbeds: ["https://example.com/"] }),
		);

		expect(await storedUpdatedAt()).toBe(NOW);
	});

	it("keeps the stored edit time when the same record replays", async () => {
		await applyChange(deps, messagePut({ text: "hello" }));
		await applyChange(deps, messagePut({ text: "hello there" }, EDIT_REV));
		await applyChange(deps, messagePut({ text: "hello there" }, tidAt(NOW, "replay")));

		expect(await storedUpdatedAt()).toBe(EDITED_AT);
	});

	it("leaves an unchanged replay of an unedited message unedited", async () => {
		await applyChange(deps, messagePut({ text: "hello" }));
		await applyChange(deps, messagePut({ text: "hello" }, EDIT_REV));

		expect(await storedUpdatedAt()).toBeNull();
	});

	it("sees the first of two versions that arrive in one change", async () => {
		const first = messagePut({ text: "hello" });
		const second = messagePut({ text: "hello there" }, EDIT_REV);

		await applyChange(deps, { ...first, puts: [...first.puts, ...second.puts] });

		expect(await storedUpdatedAt()).toBe(EDITED_AT);
	});

	it("keeps the updatedAt a client writes", async () => {
		await applyChange(deps, messagePut({ text: "hello" }));
		await applyChange(deps, messagePut({ text: "hello!", updatedAt: NOW }, EDIT_REV));

		expect(await storedUpdatedAt()).toBe(NOW);
	});
});
