import { SELF } from "@colibri-social/lexicons";
import { tidAt } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyChange, type SpaceChange } from "./apply.js";
import {
	authzChanges,
	COMMUNITY,
	closeProjectionFixture,
	database,
	deps,
	MEMBER,
	NOW,
	openProjectionFixture,
	put,
	SPACES,
	skipped,
	TEXT_CHANNEL,
	THREAD,
} from "./apply-test-helpers.js";

beforeEach(openProjectionFixture);
afterEach(closeProjectionFixture);

describe("channel projections", () => {
	const ROLE = "3lkrolemoderator";

	it("keeps who may see a channel alongside who may post in it", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "backstage",
				allowedRoles: [ROLE],
				allowedMembers: [MEMBER],
				visibleToRoles: [ROLE],
				visibleToMembers: [MEMBER],
			}),
		);

		const [row] = await database.db
			.select()
			.from(database.tables.channels)
			.where(eq(database.tables.channels.space, TEXT_CHANNEL));

		expect(row?.allowedRoles).toEqual([ROLE]);
		expect(row?.allowedMembers).toEqual([MEMBER]);
		expect(row?.visibleToRoles).toEqual([ROLE]);
		expect(row?.visibleToMembers).toEqual([MEMBER]);
	});

	it("clears the lists again when the record drops them", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "backstage",
				visibleToRoles: [ROLE],
				visibleToMembers: [MEMBER],
			}),
		);

		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "backstage",
			}),
		);

		const [row] = await database.db
			.select()
			.from(database.tables.channels)
			.where(eq(database.tables.channels.space, TEXT_CHANNEL));

		expect(row?.visibleToRoles).toEqual([]);
		expect(row?.visibleToMembers).toEqual([]);
	});
});

describe("authz changes", () => {
	it("reports the community behind every collection an authorization decision reads", async () => {
		await applyChange(
			deps,
			put(SPACES.members, COMMUNITY, "social.colibri.beta.role", "3lkrole1", {
				$type: "social.colibri.beta.role",
				name: "Moderator",
				permissions: ["member.kick"],
				position: 10,
			}),
		);

		await applyChange(
			deps,
			put(SPACES.members, COMMUNITY, "social.colibri.beta.member", MEMBER, {
				$type: "social.colibri.beta.member",
				subject: MEMBER,
				joinedAt: NOW,
				roles: [],
			}),
		);

		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "general",
			}),
		);

		await applyChange(deps, {
			space: TEXT_CHANNEL,
			author: COMMUNITY,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.channel", rkey: SELF }],
		});

		expect(authzChanges).toEqual([
			{ community: COMMUNITY, collection: "social.colibri.beta.role" },
			{ community: COMMUNITY, collection: "social.colibri.beta.member" },
			{ community: COMMUNITY, collection: "social.colibri.beta.channel" },
			{ community: COMMUNITY, collection: "social.colibri.beta.channel" },
		]);
	});

	it("stays quiet for a record no authorization decision reads", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.message", "3mry5ybrkzc22", {
				$type: "social.colibri.beta.message",
				text: "hello",
				createdAt: NOW,
			}),
		);

		expect(authzChanges).toEqual([]);
	});

	it("stays quiet for a refused write", async () => {
		await applyChange(
			deps,
			put(SPACES.members, MEMBER, "social.colibri.beta.role", "3lkrole1", {
				$type: "social.colibri.beta.role",
				name: "Self-appointed",
				permissions: ["community.manage"],
				position: 99,
			}),
		);

		expect(skipped).toHaveLength(1);
		expect(authzChanges).toEqual([]);
	});
});

describe("thread projection", () => {
	const record = (overrides: Record<string, unknown> = {}) => {
		return {
			$type: "social.colibri.beta.thread",
			name: "side conversation",
			channel: TEXT_CHANNEL,
			createdBy: MEMBER,
			createdAt: NOW,
			...overrides,
		};
	};

	const threadRows = () => {
		return database.db
			.select()
			.from(database.tables.threads)
			.where(eq(database.tables.threads.space, THREAD));
	};

	it("projects a thread the community wrote", async () => {
		await applyChange(deps, put(THREAD, COMMUNITY, "social.colibri.beta.thread", SELF, record()));

		const [row] = await threadRows();

		expect(row).toMatchObject({
			space: THREAD,
			community: COMMUNITY,
			channel: TEXT_CHANNEL,
			name: "side conversation",
			createdBy: MEMBER,
			lastActivityAt: NOW,
		});
	});

	it("refuses a thread record written by anyone but the community", async () => {
		await applyChange(deps, put(THREAD, MEMBER, "social.colibri.beta.thread", SELF, record()));

		expect(await threadRows()).toHaveLength(0);
		expect(skipped[0]?.reason).toBe("collection may only be written by the space authority");
	});

	it("refuses a thread record outside a thread space", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.thread", SELF, record()),
		);

		expect(skipped[0]?.reason).toBe(
			"collection is not expected in a social.colibri.beta.channel.text space",
		);
	});

	it("moves a thread's last activity forward when a message lands", async () => {
		const later = "2026-08-24T00:00:00.000Z";

		await applyChange(deps, put(THREAD, COMMUNITY, "social.colibri.beta.thread", SELF, record()));

		await applyChange(
			{ ...deps, now: () => later },
			put(THREAD, MEMBER, "social.colibri.beta.message", "3mry5ybrk2222", {
				$type: "social.colibri.beta.message",
				text: "over here",
				createdAt: later,
			}),
		);

		const [row] = await threadRows();

		expect(row?.lastActivityAt).toBe(later);
	});

	it("keeps a thread's last activity at the server clock for a message a few minutes ahead", async () => {
		const later = "2026-08-24T00:00:00.000Z";

		await applyChange(deps, put(THREAD, COMMUNITY, "social.colibri.beta.thread", SELF, record()));

		await applyChange(
			{ ...deps, now: () => later },
			put(THREAD, MEMBER, "social.colibri.beta.message", tidAt(later, "a"), {
				$type: "social.colibri.beta.message",
				text: "fast clock",
				createdAt: new Date(Date.parse(later) + 10 * 60 * 1000).toISOString(),
			}),
		);

		const [row] = await threadRows();

		expect(row?.lastActivityAt).toBe(later);
	});

	it("keeps a thread's last activity at the server clock for a thread record dated ahead", async () => {
		await applyChange(
			deps,
			put(
				THREAD,
				COMMUNITY,
				"social.colibri.beta.thread",
				SELF,
				record({ createdAt: "2030-01-01T00:00:00.000Z" }),
			),
		);

		const [row] = await threadRows();

		expect(row?.lastActivityAt).toBe(NOW);
	});

	it("records a follow written by the follower and forgets it on delete", async () => {
		const follows = () => {
			return database.db
				.select()
				.from(database.tables.threadFollows)
				.where(eq(database.tables.threadFollows.space, THREAD));
		};

		await applyChange(
			deps,
			put(THREAD, MEMBER, "social.colibri.beta.thread.follow", SELF, {
				$type: "social.colibri.beta.thread.follow",
				createdAt: NOW,
			}),
		);

		expect(await follows()).toHaveLength(1);

		await applyChange(deps, {
			space: THREAD,
			author: MEMBER,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.thread.follow", rkey: SELF }],
		});

		expect(await follows()).toHaveLength(0);
	});
});

describe("duplicate reaction records", () => {
	const TARGET = { did: COMMUNITY, rkey: "3lkmessage1" };
	const FIRST = "3lkreactfirst";
	const SECOND = "3lkreactsecond";

	const reactionValue = (emoji = "👍") => {
		return {
			$type: "social.colibri.beta.reaction",
			target: TARGET,
			emoji,
		};
	};

	const mirror = (rkey: string, value: Record<string, unknown>) => {
		return database.db.insert(database.tables.records).values({
			space: TEXT_CHANNEL,
			author: MEMBER,
			collection: "social.colibri.beta.reaction",
			rkey,
			cid: "bafytest",
			value,
			indexedAt: NOW,
		});
	};

	const unmirror = (rkey: string) => {
		return database.db
			.delete(database.tables.records)
			.where(eq(database.tables.records.rkey, rkey));
	};

	const remove = (rkey: string): SpaceChange => {
		return {
			space: TEXT_CHANNEL,
			author: MEMBER,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.reaction", rkey }],
		};
	};

	const storedKeys = async () => {
		return (await database.db.select().from(database.tables.reactions)).map((row) => row.rkey);
	};

	beforeEach(async () => {
		for (const rkey of [FIRST, SECOND]) {
			await mirror(rkey, reactionValue());

			await applyChange(
				deps,
				put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.reaction", rkey, reactionValue()),
			);
		}
	});

	it("keeps one row that points at the newest record", async () => {
		expect(await storedKeys()).toEqual([SECOND]);
	});

	it("falls back to the other record when the stored one is deleted", async () => {
		await unmirror(SECOND);
		await applyChange(deps, remove(SECOND));

		expect(await storedKeys()).toEqual([FIRST]);
	});

	it("keeps the reaction when the record that is not stored is deleted", async () => {
		await unmirror(FIRST);
		await applyChange(deps, remove(FIRST));

		expect(await storedKeys()).toEqual([SECOND]);
	});

	it("drops the reaction once both records are deleted", async () => {
		await unmirror(SECOND);
		await applyChange(deps, remove(SECOND));
		await unmirror(FIRST);
		await applyChange(deps, remove(FIRST));

		expect(await storedKeys()).toEqual([]);
	});

	it("updates the stored row when the same record changes", async () => {
		await database.db
			.update(database.tables.records)
			.set({ value: reactionValue("🎉") })
			.where(eq(database.tables.records.rkey, SECOND));

		await applyChange(
			deps,
			put(TEXT_CHANNEL, MEMBER, "social.colibri.beta.reaction", SECOND, reactionValue("🎉")),
		);

		const rows = await database.db.select().from(database.tables.reactions);

		expect(rows.map((row) => [row.rkey, row.emoji]).sort()).toEqual([
			[FIRST, "👍"],
			[SECOND, "🎉"],
		]);
	});
});
