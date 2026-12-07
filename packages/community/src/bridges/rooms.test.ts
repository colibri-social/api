import { channelSpace, SPACE_TYPES } from "@colibri-social/lexicons";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { BridgeRegistration } from "./index.js";
import {
	ADMIN,
	ALICE,
	ALICE_DID,
	BRIDGE,
	COMMUNITY,
	expectFailure,
	GENERAL,
	installed,
	keyOf,
	linked,
	MEMBER,
	messages,
	OTHER_BRIDGE,
	openThread,
	RANDOM,
	t,
	useBridgesHarness,
	VOICE,
} from "./test-helpers.js";

useBridgesHarness();

describe("open channels", () => {
	const open = async (channels: string[]): Promise<BridgeRegistration> => {
		const registration = await installed();

		return t.bridges.update(keyOf(registration), { channels });
	};

	it("lists readable text channels without a voice.chat grant", async () => {
		await t.database.db
			.update(t.database.tables.channels)
			.set({ visibleToRoles: ["mods"] })
			.where(eq(t.database.tables.channels.space, RANDOM));

		const registration = await open([GENERAL]);
		const channels = await t.bridges.listChannels(BRIDGE, keyOf(registration));

		expect(channels.map((channel) => [channel.row.space, channel.open])).toEqual([[GENERAL, true]]);
	});

	describe("voice channel discovery", () => {
		const everyone = "3lkroleall001";

		beforeEach(async () => {
			await t.database.db.insert(t.database.tables.roles).values({
				community: COMMUNITY,
				rkey: everyone,
				name: "Everyone",
				isDefault: true,
				permissions: ["channel.view", "voice.chat"],
				position: 0,
			});
		});

		it("lists a public voice chat before the bridge has opened it", async () => {
			const registration = await installed();
			const channels = await t.bridges.listChannels(BRIDGE, keyOf(registration));

			expect(channels.find((channel) => channel.row.space === VOICE)).toMatchObject({
				open: false,
			});
		});

		it("lets a channel allow voice.chat denied to the default role by its category", async () => {
			const category = "3lkcategory01";

			await t.database.db.insert(t.database.tables.categories).values({
				community: COMMUNITY,
				rkey: category,
				name: "Chat",
				permissionOverrides: [{ role: everyone, allow: [], deny: ["voice.chat"] }],
			});

			await t.database.db
				.update(t.database.tables.channels)
				.set({ category })
				.where(eq(t.database.tables.channels.space, VOICE));

			const registration = await installed();
			const denied = await t.bridges.listChannels(BRIDGE, keyOf(registration));

			expect(denied.map((channel) => channel.row.space)).not.toContain(VOICE);

			await t.database.db
				.update(t.database.tables.channels)
				.set({ permissionOverrides: [{ role: everyone, allow: ["voice.chat"], deny: [] }] })
				.where(eq(t.database.tables.channels.space, VOICE));

			const allowed = await t.bridges.listChannels(BRIDGE, keyOf(registration));

			expect(allowed.map((channel) => channel.row.space)).toContain(VOICE);
		});

		it("omits voice chat when the default role cannot view its channel", async () => {
			await t.database.db
				.update(t.database.tables.channels)
				.set({ permissionOverrides: [{ role: everyone, allow: [], deny: ["channel.view"] }] })
				.where(eq(t.database.tables.channels.space, VOICE));

			const registration = await installed();
			const channels = await t.bridges.listChannels(BRIDGE, keyOf(registration));

			expect(channels.map((channel) => channel.row.space)).not.toContain(VOICE);
		});

		it("ignores a personal chat denial when listing voice channels", async () => {
			const category = "3lkcategory01";

			await t.database.db.insert(t.database.tables.categories).values({
				community: COMMUNITY,
				rkey: category,
				name: "Chat",
				permissionOverrides: [{ member: MEMBER, allow: [], deny: ["voice.chat"] }],
			});

			await t.database.db.update(t.database.tables.channels).set({ category });

			const registration = await installed();
			const channels = await t.bridges.listChannels(BRIDGE, keyOf(registration));

			expect(channels.map((channel) => channel.row.space)).toContain(VOICE);
		});
	});

	it("lists channels for a bridge with no links or open channels", async () => {
		const registration = await installed();
		const channels = await t.bridges.listChannels(BRIDGE, keyOf(registration));

		expect(channels.map((channel) => [channel.row.space, channel.open])).toEqual([
			[GENERAL, false],
			[RANDOM, false],
		]);
	});

	it("refuses to list channels for another bridge's registration", async () => {
		const registration = await installed();

		await expectFailure(t.bridges.listChannels(OTHER_BRIDGE, keyOf(registration)), "forbidden");
	});

	it("refuses an open channel the community does not have", async () => {
		const missing = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkmissing001");

		await expectFailure(open([missing]), "channelNotFound");
	});

	it("lets the bridge read and post in an open channel", async () => {
		const registration = await open([GENERAL]);

		expect(await t.bridges.mayRead(BRIDGE, GENERAL)).toBe(true);
		expect(await t.bridges.mayRead(BRIDGE, RANDOM)).toBe(false);

		await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "bridge created",
		});

		expect(await messages()).toHaveLength(1);
	});

	it("revokes reading and posting when the channel is closed again", async () => {
		const registration = await open([GENERAL]);

		await t.bridges.update(keyOf(registration), { channels: [] });

		expect(await t.bridges.mayRead(BRIDGE, GENERAL)).toBe(false);

		await expectFailure(
			t.bridges.postMessage(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				author: ALICE,
				text: "too late",
			}),
			"channelNotLinked",
		);
	});
});

describe("member lookup", () => {
	const MOD = "3lkrolemod001";
	const HELPER = "3lkrolehelp01";

	const seedMember = async (did: string, roles: string[]) => {
		await t.database.db.insert(t.database.tables.members).values({
			community: COMMUNITY,
			did,
			roles,
			joinedAt: t.clock.toISOString(),
		});
	};

	beforeEach(async () => {
		await t.database.db.insert(t.database.tables.roles).values([
			{
				community: COMMUNITY,
				rkey: HELPER,
				name: "Helper",
				permissions: ["label.apply"],
				position: 1,
			},
			{
				community: COMMUNITY,
				rkey: MOD,
				name: "Mod",
				permissions: ["member.kick"],
				position: 5,
			},
		]);
	});

	it("reports a member's roles highest first and their permissions", async () => {
		const registration = await linked();

		await seedMember(MEMBER, [HELPER, MOD]);

		const standing = await t.bridges.member(BRIDGE, keyOf(registration), MEMBER);

		expect(standing).toMatchObject({ did: MEMBER, member: true, owner: false });
		expect(standing.roles.map((role) => role.rkey)).toEqual([MOD, HELPER]);

		expect(standing.permissions).toEqual(
			expect.arrayContaining(["member.kick", "label.apply", "message.send"]),
		);
	});

	it("applies the channel's overrides when a channel is given", async () => {
		const registration = await linked();

		await seedMember(MEMBER, [HELPER]);

		await t.database.db
			.update(t.database.tables.channels)
			.set({ permissionOverrides: [{ role: HELPER, allow: [], deny: ["message.send"] }] })
			.where(eq(t.database.tables.channels.space, GENERAL));

		const everywhere = await t.bridges.member(BRIDGE, keyOf(registration), MEMBER);
		const inGeneral = await t.bridges.member(BRIDGE, keyOf(registration), MEMBER, GENERAL);

		expect(everywhere.permissions).toContain("message.send");
		expect(inGeneral.permissions).not.toContain("message.send");
		expect(inGeneral.permissions).toContain("channel.view");
	});

	it("reports outsiders and banned members as non-members with nothing held", async () => {
		const registration = await linked();
		const banned = "did:plc:bannedxxxxxxxxxxxxxxxxxxxxxx";

		await seedMember(banned, [MOD]);

		await t.database.db.insert(t.database.tables.moderationLog).values({
			community: COMMUNITY,
			rkey: "3lkban0000001",
			action: "ban",
			subject: banned,
			createdBy: ADMIN,
			createdAt: t.clock.toISOString(),
		});

		for (const did of [ALICE_DID, banned]) {
			expect(await t.bridges.member(BRIDGE, keyOf(registration), did)).toEqual({
				did,
				member: false,
				owner: false,
				roles: [],
				permissions: [],
			});
		}
	});

	it("accepts open channels and threads beside them, and refuses other channels", async () => {
		const registration = await t.bridges.update(keyOf(await installed()), { channels: [GENERAL] });
		const thread = await openThread("3lkthread0008", GENERAL);

		await seedMember(MEMBER, []);

		for (const channel of [GENERAL, thread]) {
			await expect(
				t.bridges.member(BRIDGE, keyOf(registration), MEMBER, channel),
			).resolves.toMatchObject({ member: true });
		}

		await expectFailure(
			t.bridges.member(BRIDGE, keyOf(registration), MEMBER, RANDOM),
			"channelNotLinked",
		);
	});

	it("refuses another bridge and a paused registration", async () => {
		const registration = await linked();

		await expectFailure(t.bridges.member(OTHER_BRIDGE, keyOf(registration), MEMBER), "forbidden");

		await t.bridges.update(keyOf(registration), { enabled: false });

		await expectFailure(t.bridges.member(BRIDGE, keyOf(registration), MEMBER), "disabled");
	});
});
