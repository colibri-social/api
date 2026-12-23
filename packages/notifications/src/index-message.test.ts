import {
	type NotificationLevel,
	openTestDatabase,
	type TestDatabase,
} from "@colibri-social/appview-db";
import { channelSpace, threadSpace } from "@colibri-social/lexicons";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NotificationDeps } from "./deps.js";
import { indexMessage } from "./index-message.js";

const COMMUNITY = "did:plc:community0000000000000000";
const CHANNEL = channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkchannel1");
const AUTHOR = "did:plc:author00000000000000000000";
const NOW = "2026-08-23T00:00:00.000Z";

let database: TestDatabase;
let deps: NotificationDeps;
let readable: Set<string> | null;

const pushDevice = async (did: string) => {
	await database.db.insert(database.tables.pushSubscriptions).values({
		id: `push-${did}`,
		actor: did,
		provider: "fcm",
		platform: "android",
		token: `token-${did}`,
		createdAt: NOW,
	});
};

const member = async (did: string, roles: string[] = [], device = true) => {
	await database.db.insert(database.tables.members).values({
		community: COMMUNITY,
		did,
		roles,
		joinedAt: NOW,
	});

	if (device) {
		await pushDevice(did);
	}
};

const role = async (
	rkey: string,
	options: Partial<{
		name: string;
		mentionable: boolean;
		permissions: string[];
		isDefault: boolean;
	}> = {},
) => {
	await database.db.insert(database.tables.roles).values({
		community: COMMUNITY,
		rkey,
		name: options.name ?? rkey,
		mentionable: options.mentionable ?? false,
		isDefault: options.isDefault ?? false,
		permissions: options.permissions ?? [],
	});
};

const mute = async (did: string, subject: string) => {
	await database.db.insert(database.tables.mutes).values({
		did,
		rkey: `mute-${subject}`,
		subject,
		createdAt: NOW,
	});
};

const block = async (did: string, subject: string) => {
	await database.db.insert(database.tables.blocks).values({
		did,
		rkey: `block-${subject}`,
		subject,
		createdAt: NOW,
	});
};

const notificationLevel = async (did: string, level: NotificationLevel) => {
	await database.db.insert(database.tables.actorSettings).values({ did, notificationLevel: level });
};

const spaceLevel = async (did: string, community: string, level: NotificationLevel) => {
	await database.db.insert(database.tables.spaceNotifications).values({ did, community, level });
};

const viewing = async (did: string, channel: string, seenAt: string = NOW) => {
	await database.db.insert(database.tables.presenceConnections).values({
		id: `${did}-${channel}-${seenAt}`,
		did,
		viewingChannel: channel,
		seenAt,
	});
};

const rowsFor = async (recipient: string) => {
	return database.db
		.select()
		.from(database.tables.notifications)
		.where(and(eq(database.tables.notifications.recipient, recipient)));
};

const mentionFacet = (did: string) => {
	return {
		index: { byteStart: 0, byteEnd: 1 },
		features: [{ $type: "social.colibri.beta.richtext.facet#mention", did }],
	};
};

const roleFacet = (roleKey: string) => {
	return {
		index: { byteStart: 0, byteEnd: 1 },
		features: [{ $type: "social.colibri.beta.richtext.facet#role", role: roleKey }],
	};
};

beforeEach(async () => {
	database = await openTestDatabase();
	readable = null;

	deps = {
		db: database.db,
		tables: database.tables,
		now: () => NOW,
		mayRead: async (_space, did) => readable === null || readable.has(did),
	};

	await member(AUTHOR);
});

afterEach(async () => {
	await database.destroy();
});

describe("indexMessage", () => {
	it("notifies a directly mentioned member", async () => {
		const recipient = "did:plc:recipient000000000000000";

		await member(recipient);

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: [mentionFacet(recipient)],
			parentAuthor: null,
			parentRkey: null,
		});

		const rows = await rowsFor(recipient);

		expect(rows).toHaveLength(1);
		expect(rows[0]?.kind).toBe("mention");
	});

	it("does not notify a member who may not read the space", async () => {
		const recipient = "did:plc:recipient000000000000000";

		await member(recipient);
		readable = new Set([AUTHOR]);

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: [mentionFacet(recipient)],
			parentAuthor: null,
			parentRkey: null,
		});

		expect(await rowsFor(recipient)).toHaveLength(0);
	});

	it("does not notify a reply's author when they lost access to the space", async () => {
		const recipient = "did:plc:recipient000000000000000";

		await member(recipient);
		readable = new Set([AUTHOR]);

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: null,
			parentAuthor: recipient,
			parentRkey: "3lkmsg0",
		});

		expect(await rowsFor(recipient)).toHaveLength(0);
	});

	it("notifies the parent author as a reply", async () => {
		const recipient = "did:plc:recipient000000000000000";

		await member(recipient);

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: null,
			parentAuthor: recipient,
			parentRkey: "3lkparent1",
		});

		const rows = await rowsFor(recipient);

		expect(rows).toHaveLength(1);
		expect(rows[0]?.kind).toBe("reply");
	});

	it("notifies every other member with a plain message notification", async () => {
		const recipient = "did:plc:recipient000000000000000";

		await member(recipient);
		await notificationLevel(recipient, "all");

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: null,
			parentAuthor: null,
			parentRkey: null,
		});

		const rows = await rowsFor(recipient);

		expect(rows).toHaveLength(1);
		expect(rows[0]?.kind).toBe("message");
	});

	it("skips plain messages for a member who never set a level", async () => {
		const recipient = "did:plc:recipient000000000000000";

		await member(recipient);

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: null,
			parentAuthor: null,
			parentRkey: null,
		});

		expect(await rowsFor(recipient)).toHaveLength(0);
	});

	describe("for a member without a push device", () => {
		const recipient = "did:plc:nodevice00000000000000000";

		beforeEach(async () => {
			await member(recipient, [], false);
			await notificationLevel(recipient, "all");
		});

		it("returns a plain message notification without storing it", async () => {
			const returned = await indexMessage(deps, {
				space: CHANNEL,
				community: COMMUNITY,
				author: AUTHOR,
				rkey: "3lkmsg1",
				facets: null,
				parentAuthor: null,
				parentRkey: null,
			});

			expect(returned.filter((row) => row.recipient === recipient)).toHaveLength(1);
			expect(await rowsFor(recipient)).toHaveLength(0);
		});

		it("stores a plain message notification for someone who uses another AppView", async () => {
			deps.usesOtherAppviews = async (dids) => {
				return new Set(dids.filter((did) => did === recipient));
			};

			await indexMessage(deps, {
				space: CHANNEL,
				community: COMMUNITY,
				author: AUTHOR,
				rkey: "3lkmsg1",
				facets: null,
				parentAuthor: null,
				parentRkey: null,
			});

			expect(await rowsFor(recipient)).toHaveLength(1);
		});

		it("still stores a mention", async () => {
			await indexMessage(deps, {
				space: CHANNEL,
				community: COMMUNITY,
				author: AUTHOR,
				rkey: "3lkmsg1",
				facets: [mentionFacet(recipient)],
				parentAuthor: null,
				parentRkey: null,
			});

			const rows = await rowsFor(recipient);

			expect(rows).toHaveLength(1);
			expect(rows[0]?.kind).toBe("mention");
		});
	});

	it("skips the plain message audience for an edit but keeps a new mention", async () => {
		const plain = "did:plc:plain00000000000000000000";
		const mentioned = "did:plc:mentioned0000000000000000";

		await member(plain);
		await member(mentioned);
		await notificationLevel(plain, "all");

		const returned = await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: [mentionFacet(mentioned)],
			parentAuthor: null,
			parentRkey: null,
			edited: true,
		});

		expect(returned.map((row) => [row.recipient, row.kind])).toEqual([[mentioned, "mention"]]);
		expect(await rowsFor(plain)).toHaveLength(0);
	});

	describe("in a thread", () => {
		const THREAD = threadSpace(COMMUNITY, "3lkthread2");
		const outsider = "did:plc:outsider0000000000000000";

		const sendInThread = (rkey: string, facets: unknown[] | null = null) => {
			return indexMessage(deps, {
				space: THREAD,
				community: COMMUNITY,
				author: AUTHOR,
				rkey,
				facets,
				parentAuthor: null,
				parentRkey: null,
			});
		};

		const posted = async (did: string, rkey: string) => {
			await database.db.insert(database.tables.messages).values({
				space: THREAD,
				author: did,
				rkey,
				placement: rkey,
				community: COMMUNITY,
				text: "hello",
				createdAt: NOW,
				indexedAt: NOW,
			});
		};

		it("does not notify a member who neither follows nor posted in it", async () => {
			await member(outsider);

			await sendInThread("3lkthreadmsg1");

			expect(await rowsFor(outsider)).toHaveLength(0);
		});

		it("notifies a follower with a plain message notification", async () => {
			const follower = "did:plc:follower0000000000000000";

			await member(follower);
			await notificationLevel(follower, "all");

			await database.db
				.insert(database.tables.threadFollows)
				.values({ space: THREAD, did: follower, createdAt: NOW });

			await sendInThread("3lkthreadmsg2");

			const rows = await rowsFor(follower);

			expect(rows).toHaveLength(1);
			expect(rows[0]?.kind).toBe("message");
		});

		it("notifies a member who posted in it earlier", async () => {
			const poster = "did:plc:poster00000000000000000";

			await member(poster);
			await notificationLevel(poster, "all");
			await posted(poster, "3lkthreadmsg3");

			await sendInThread("3lkthreadmsg4");

			const rows = await rowsFor(poster);

			expect(rows).toHaveLength(1);
			expect(rows[0]?.kind).toBe("message");
		});

		it("still notifies a mentioned member outside it", async () => {
			await member(outsider);

			await sendInThread("3lkthreadmsg5", [mentionFacet(outsider)]);

			const rows = await rowsFor(outsider);

			expect(rows).toHaveLength(1);
			expect(rows[0]?.kind).toBe("mention");
		});

		it("keeps notifying a member who was mentioned in it before", async () => {
			await member(outsider);
			await notificationLevel(outsider, "all");
			await sendInThread("3lkthreadmsg6", [mentionFacet(outsider)]);
			await sendInThread("3lkthreadmsg7");

			const rows = await rowsFor(outsider);

			expect(rows.map((row) => row.kind).sort()).toEqual(["mention", "message"]);
		});

		it("reports a mentioned member even while they are viewing it", async () => {
			const pinged: { space: string; dids: readonly string[] }[] = [];

			deps.threadPinged = async (space, dids) => {
				pinged.push({ space, dids });
			};

			await member(outsider);
			await viewing(outsider, THREAD);
			await sendInThread("3lkthreadmsg8", [mentionFacet(outsider)]);
			await sendInThread("3lkthreadmsg9");

			expect(await rowsFor(outsider)).toHaveLength(0);
			expect(pinged).toEqual([{ space: THREAD, dids: [outsider] }]);
		});

		describe("after a poster left it", () => {
			const leaver = "did:plc:leaver00000000000000000";

			const leave = async (did: string) => {
				await database.db
					.insert(database.tables.leftThreads)
					.values({ did, space: THREAD, leftAt: NOW });
			};

			const leftRows = () => {
				return database.db
					.select()
					.from(database.tables.leftThreads)
					.where(eq(database.tables.leftThreads.did, leaver));
			};

			beforeEach(async () => {
				await member(leaver);
				await notificationLevel(leaver, "all");
				await posted(leaver, "3lkleftmsg01");
				await leave(leaver);
			});

			it("drops them from plain message notifications", async () => {
				await sendInThread("3lkleftmsg02");

				expect(await rowsFor(leaver)).toHaveLength(0);
				expect(await leftRows()).toHaveLength(1);
			});

			it("keeps notifying them while they follow it", async () => {
				await database.db
					.insert(database.tables.threadFollows)
					.values({ space: THREAD, did: leaver, createdAt: NOW });

				await sendInThread("3lkleftmsg03");

				expect(await rowsFor(leaver)).toHaveLength(1);
			});

			it("notifies them for a mention and brings them back", async () => {
				await sendInThread("3lkleftmsg04", [mentionFacet(leaver)]);

				const rows = await rowsFor(leaver);

				expect(rows).toHaveLength(1);
				expect(rows[0]?.kind).toBe("mention");
				expect(await leftRows()).toHaveLength(0);

				await sendInThread("3lkleftmsg05");
				expect(await rowsFor(leaver)).toHaveLength(2);
			});

			it("brings them back for a reply to their message", async () => {
				await indexMessage(deps, {
					space: THREAD,
					community: COMMUNITY,
					author: AUTHOR,
					rkey: "3lkleftmsg06",
					facets: null,
					parentAuthor: leaver,
					parentRkey: "3lkleftmsg01",
				});

				expect((await rowsFor(leaver))[0]?.kind).toBe("reply");
				expect(await leftRows()).toHaveLength(0);
			});

			it("keeps them out when someone they blocked pings them", async () => {
				await block(leaver, AUTHOR);

				await sendInThread("3lkleftmsg08", [mentionFacet(leaver)]);

				expect(await rowsFor(leaver)).toHaveLength(0);
				expect(await leftRows()).toHaveLength(1);
			});

			it("keeps them out when a message that already pinged them is indexed again", async () => {
				await sendInThread("3lkleftmsg07", [mentionFacet(leaver)]);
				await leave(leaver);

				await sendInThread("3lkleftmsg07", [mentionFacet(leaver)]);

				expect(await leftRows()).toHaveLength(1);
			});
		});
	});

	it("prefers a mention over a plain message and inserts only one row", async () => {
		const recipient = "did:plc:recipient000000000000000";

		await member(recipient);

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: [mentionFacet(recipient)],
			parentAuthor: null,
			parentRkey: null,
		});

		const rows = await rowsFor(recipient);

		expect(rows).toHaveLength(1);
		expect(rows[0]?.kind).toBe("mention");
	});

	it("never notifies the author about their own message", async () => {
		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: [mentionFacet(AUTHOR)],
			parentAuthor: AUTHOR,
			parentRkey: "3lkparent1",
		});

		const rows = await rowsFor(AUTHOR);

		expect(rows).toHaveLength(0);
	});

	it("suppresses a plain message for a recipient on mentionsAndReplies but keeps mentions and replies", async () => {
		const mentioned = "did:plc:mentioned0000000000000000";
		const replied = "did:plc:replied00000000000000000";
		const plain = "did:plc:plain0000000000000000000";

		await member(mentioned);
		await member(replied);
		await member(plain);
		await notificationLevel(mentioned, "mentionsAndReplies");
		await notificationLevel(replied, "mentionsAndReplies");
		await notificationLevel(plain, "mentionsAndReplies");

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: [mentionFacet(mentioned)],
			parentAuthor: replied,
			parentRkey: "3lkparent1",
		});

		expect((await rowsFor(mentioned))[0]?.kind).toBe("mention");
		expect((await rowsFor(replied))[0]?.kind).toBe("reply");
		expect(await rowsFor(plain)).toHaveLength(0);
	});

	it("suppresses a notification for a recipient who muted the author", async () => {
		const recipient = "did:plc:recipient000000000000000";

		await member(recipient);
		await mute(recipient, AUTHOR);

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: [mentionFacet(recipient)],
			parentAuthor: null,
			parentRkey: null,
		});

		expect(await rowsFor(recipient)).toHaveLength(0);
	});

	describe("for a recipient who blocked the author", () => {
		const recipient = "did:plc:blocker00000000000000000";

		beforeEach(async () => {
			await member(recipient);
			await block(recipient, AUTHOR);
		});

		it("skips a mention", async () => {
			await indexMessage(deps, {
				space: CHANNEL,
				community: COMMUNITY,
				author: AUTHOR,
				rkey: "3lkblock1",
				facets: [mentionFacet(recipient)],
				parentAuthor: null,
				parentRkey: null,
			});

			expect(await rowsFor(recipient)).toHaveLength(0);
		});

		it("skips a reply and a plain message", async () => {
			await indexMessage(deps, {
				space: CHANNEL,
				community: COMMUNITY,
				author: AUTHOR,
				rkey: "3lkblock2",
				facets: null,
				parentAuthor: recipient,
				parentRkey: "3lkparent1",
			});

			await indexMessage(deps, {
				space: CHANNEL,
				community: COMMUNITY,
				author: AUTHOR,
				rkey: "3lkblock3",
				facets: null,
				parentAuthor: null,
				parentRkey: null,
			});

			expect(await rowsFor(recipient)).toHaveLength(0);
		});

		it("still notifies someone else who did not block them", async () => {
			const other = "did:plc:other000000000000000000";

			await member(other);

			await indexMessage(deps, {
				space: CHANNEL,
				community: COMMUNITY,
				author: AUTHOR,
				rkey: "3lkblock4",
				facets: [mentionFacet(other), mentionFacet(recipient)],
				parentAuthor: null,
				parentRkey: null,
			});

			expect(await rowsFor(other)).toHaveLength(1);
			expect(await rowsFor(recipient)).toHaveLength(0);
		});
	});

	it("suppresses a notification for a recipient who muted the community", async () => {
		const recipient = "did:plc:recipient000000000000000";

		await member(recipient);
		await mute(recipient, COMMUNITY);

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: null,
			parentAuthor: null,
			parentRkey: null,
		});

		expect(await rowsFor(recipient)).toHaveLength(0);
	});

	it("does not notify a mentioned DID that holds no member row", async () => {
		const outsider = "did:plc:outsider00000000000000000";

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: [mentionFacet(outsider)],
			parentAuthor: null,
			parentRkey: null,
		});

		expect(await rowsFor(outsider)).toHaveLength(0);
	});

	describe("role mentions", () => {
		it("notifies role holders when the role is mentionable", async () => {
			const holder = "did:plc:holder0000000000000000000";

			await role("3lkrole1", { name: "Moderators", mentionable: true });
			await member(holder, ["3lkrole1"]);

			await indexMessage(deps, {
				space: CHANNEL,
				community: COMMUNITY,
				author: AUTHOR,
				rkey: "3lkmsg1",
				facets: [roleFacet("3lkrole1")],
				parentAuthor: null,
				parentRkey: null,
			});

			const rows = await rowsFor(holder);

			expect(rows).toHaveLength(1);
			expect(rows[0]?.kind).toBe("mention");
			expect(rows[0]?.mentionRole).toBe("Moderators");
		});

		it("notifies role holders when a non-mentionable role is pinged by someone holding mention.roles", async () => {
			const holder = "did:plc:holder0000000000000000000";

			await role("3lkrole1", { name: "Moderators", mentionable: false });
			await role("3lkrole2", { name: "Staff", mentionable: false, permissions: ["mention.roles"] });
			await member(holder, ["3lkrole1"]);

			await database.db
				.update(database.tables.members)
				.set({ roles: ["3lkrole2"] })
				.where(
					and(
						eq(database.tables.members.community, COMMUNITY),
						eq(database.tables.members.did, AUTHOR),
					),
				);

			await indexMessage(deps, {
				space: CHANNEL,
				community: COMMUNITY,
				author: AUTHOR,
				rkey: "3lkmsg1",
				facets: [roleFacet("3lkrole1")],
				parentAuthor: null,
				parentRkey: null,
			});

			const rows = await rowsFor(holder);

			expect(rows).toHaveLength(1);
			expect(rows[0]?.kind).toBe("mention");
		});

		it("never notifies holders of the default role, even when it claims to be mentionable", async () => {
			const holder = "did:plc:holder0000000000000000000";

			await role("3lkmembers", { name: "Members", mentionable: true, isDefault: true });
			await role("3lkrole2", { name: "Staff", permissions: ["mention.roles"] });
			await member(holder, ["3lkmembers"]);
			await notificationLevel(holder, "mentionsAndReplies");

			await database.db
				.update(database.tables.members)
				.set({ roles: ["3lkrole2"] })
				.where(
					and(
						eq(database.tables.members.community, COMMUNITY),
						eq(database.tables.members.did, AUTHOR),
					),
				);

			await indexMessage(deps, {
				space: CHANNEL,
				community: COMMUNITY,
				author: AUTHOR,
				rkey: "3lkmsg1",
				facets: [roleFacet("3lkmembers")],
				parentAuthor: null,
				parentRkey: null,
			});

			expect(await rowsFor(holder)).toHaveLength(0);
		});

		it("does not notify role holders for a non-mentionable role when the author lacks mention.roles", async () => {
			const holder = "did:plc:holder0000000000000000000";

			await role("3lkrole1", { name: "Moderators", mentionable: false });
			await member(holder, ["3lkrole1"]);
			await notificationLevel(holder, "mentionsAndReplies");

			await indexMessage(deps, {
				space: CHANNEL,
				community: COMMUNITY,
				author: AUTHOR,
				rkey: "3lkmsg1",
				facets: [roleFacet("3lkrole1")],
				parentAuthor: null,
				parentRkey: null,
			});

			expect(await rowsFor(holder)).toHaveLength(0);
		});
	});
});

describe("someone already looking at the channel", () => {
	const reader = "did:plc:reader0000000000000000000";

	it("gets no notification for a mention in the channel they are reading", async () => {
		await member(reader);
		await viewing(reader, CHANNEL);

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg1",
			facets: [mentionFacet(reader)],
			parentAuthor: null,
			parentRkey: null,
		});

		expect(await rowsFor(reader)).toHaveLength(0);
	});

	it("still gets one when they are reading a different channel", async () => {
		await member(reader);
		await viewing(reader, channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkelse"));

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg2",
			facets: [mentionFacet(reader)],
			parentAuthor: null,
			parentRkey: null,
		});

		expect(await rowsFor(reader)).toHaveLength(1);
	});

	it("gets none when any one of their devices reads the channel", async () => {
		await member(reader);
		await viewing(reader, channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkelse"));
		await viewing(reader, CHANNEL);

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg3",
			facets: [mentionFacet(reader)],
			parentAuthor: null,
			parentRkey: null,
		});

		expect(await rowsFor(reader)).toHaveLength(0);
	});

	it("ignores a view left behind by a connection that stopped reporting", async () => {
		await member(reader);
		await viewing(reader, CHANNEL, "2026-08-22T23:50:00.000Z");

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmsg4",
			facets: [mentionFacet(reader)],
			parentAuthor: null,
			parentRkey: null,
		});

		expect(await rowsFor(reader)).toHaveLength(1);
	});
});

describe("muted channels", () => {
	const reader = "did:plc:muter0000000000000000000000";

	it("skips a mention in a channel the recipient muted", async () => {
		await member(reader);
		await mute(reader, CHANNEL);

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmute1",
			facets: [mentionFacet(reader)],
			parentAuthor: null,
			parentRkey: null,
		});

		expect(await rowsFor(reader)).toHaveLength(0);
	});

	it("still notifies for a channel the recipient did not mute", async () => {
		await member(reader);
		await mute(reader, channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkother"));

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmute2",
			facets: [mentionFacet(reader)],
			parentAuthor: null,
			parentRkey: null,
		});

		expect(await rowsFor(reader)).toHaveLength(1);
	});

	it("skips a mention from a community the recipient muted", async () => {
		await member(reader);
		await mute(reader, COMMUNITY);

		await indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkmute3",
			facets: [mentionFacet(reader)],
			parentAuthor: null,
			parentRkey: null,
		});

		expect(await rowsFor(reader)).toHaveLength(0);
	});
});

describe("notification levels", () => {
	const reader = "did:plc:levels000000000000000000000";

	const send = (rkey: string, facets: unknown[] = [], space = CHANNEL) => {
		return indexMessage(deps, {
			space,
			community: COMMUNITY,
			author: AUTHOR,
			rkey,
			facets,
			parentAuthor: null,
			parentRkey: null,
		});
	};

	it("drops every notification on the nothing level, mentions included", async () => {
		await member(reader);
		await notificationLevel(reader, "nothing");

		await send("3lklevel1", [mentionFacet(reader)]);

		expect(await rowsFor(reader)).toHaveLength(0);
	});

	it("lets a Space level override the global one", async () => {
		await member(reader);
		await notificationLevel(reader, "mentionsAndReplies");
		await spaceLevel(reader, COMMUNITY, "all");

		await send("3lklevel2");

		expect((await rowsFor(reader))[0]?.kind).toBe("message");
	});

	it("silences a Space set to nothing while the global level is all", async () => {
		await member(reader);
		await spaceLevel(reader, COMMUNITY, "nothing");

		await send("3lklevel3", [mentionFacet(reader)]);

		expect(await rowsFor(reader)).toHaveLength(0);
	});

	it("keeps mentions but drops plain messages in a Space on mentionsAndReplies", async () => {
		const plain = "did:plc:plainlevel00000000000000000";

		await member(reader);
		await member(plain);
		await spaceLevel(reader, COMMUNITY, "mentionsAndReplies");
		await spaceLevel(plain, COMMUNITY, "mentionsAndReplies");

		await send("3lklevel4", [mentionFacet(reader)]);

		expect((await rowsFor(reader))[0]?.kind).toBe("mention");
		expect(await rowsFor(plain)).toHaveLength(0);
	});

	it("ignores a level set for a different Space", async () => {
		await member(reader);
		await notificationLevel(reader, "all");
		await spaceLevel(reader, "did:plc:othercommunity000000000000", "nothing");

		await send("3lklevel5");

		expect(await rowsFor(reader)).toHaveLength(1);
	});

	it("skips a mention in a thread the recipient muted", async () => {
		const thread = threadSpace(COMMUNITY, "3lkthread1");

		await member(reader);
		await mute(reader, thread);

		await send("3lklevel6", [mentionFacet(reader)], thread);

		expect(await rowsFor(reader)).toHaveLength(0);
	});
});

describe("a community with more recipients than one query can save", () => {
	const crowd = async (size: number, roles: string[] = []) => {
		const dids = Array.from({ length: size }, (_, index) => `did:plc:crowd${index}`);

		for (let start = 0; start < size; start += 1_000) {
			const batch = dids.slice(start, start + 1_000);

			await database.db
				.insert(database.tables.members)
				.values(batch.map((did) => ({ community: COMMUNITY, did, roles, joinedAt: NOW })));

			await database.db.insert(database.tables.pushSubscriptions).values(
				batch.map((did) => ({
					id: `push-${did}`,
					actor: did,
					provider: "fcm" as const,
					platform: "android" as const,
					token: `token-${did}`,
					createdAt: NOW,
				})),
			);

			await database.db
				.insert(database.tables.actorSettings)
				.values(batch.map((did) => ({ did, notificationLevel: "all" as const })));
		}
	};

	const post = (facets: unknown[]) => {
		return indexMessage(deps, {
			space: CHANNEL,
			community: COMMUNITY,
			author: AUTHOR,
			rkey: "3lkcrowd",
			facets,
			parentAuthor: null,
			parentRkey: null,
		});
	};

	const savedCount = () => {
		return database.db.$count(database.tables.notifications);
	};

	it("saves a notification for everyone when a message is posted", async () => {
		await crowd(5_000);

		expect(await post([])).toHaveLength(5_000);
		expect(await savedCount()).toBe(5_000);
	});

	it("saves a notification for everyone when their role is mentioned", async () => {
		await role("everyone", { mentionable: true });
		await crowd(11_000, ["everyone"]);

		const rows = await post([roleFacet("everyone")]);

		expect(rows).toHaveLength(11_000);
		expect(rows.every((row) => row.kind === "mention")).toBe(true);
		expect(await savedCount()).toBe(11_000);
	});
});
