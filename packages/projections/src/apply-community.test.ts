import { channelSpace, SELF, toLexForm } from "@colibri-social/lexicons";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyChange } from "./apply.js";
import {
	authzChanges,
	COMMUNITY,
	closeProjectionFixture,
	database,
	deps,
	jsonBlob,
	MEMBER,
	NOW,
	openProjectionFixture,
	PICTURE_CID,
	put,
	SPACES,
	skipped,
	TEXT_CHANNEL,
} from "./apply-test-helpers.js";

beforeEach(openProjectionFixture);
afterEach(closeProjectionFixture);

describe("community projections", () => {
	it("creates a community row from its profile record, deriving every space uri", async () => {
		await applyChange(
			deps,
			put(SPACES.profile, COMMUNITY, "social.colibri.beta.community", SELF, {
				$type: "social.colibri.beta.community",
				name: "Protocol Nerds",
				managingApp: "did:web:appview.test",
				description: "a place",
			}),
		);

		const [row] = await database.db.select().from(database.tables.communities);

		expect(row?.name).toBe("Protocol Nerds");
		expect(row?.managingApp).toBe("did:web:appview.test");
		expect(row?.profileSpace).toBe(SPACES.profile);
		expect(row?.membersSpace).toBe(SPACES.members);
		expect(row?.moderationSpace).toBe(SPACES.moderation);
	});

	it("forgets a confirmed host record only when the managing AppView changes", async () => {
		const { communities } = database.tables;

		const publish = (managingApp: string, name: string) => {
			return applyChange(
				deps,
				put(SPACES.profile, COMMUNITY, "social.colibri.beta.community", SELF, {
					$type: "social.colibri.beta.community",
					name,
					managingApp,
				}),
			);
		};

		const confirmed = async () => {
			const [row] = await database.db.select().from(communities);

			return row?.hostRecordApp;
		};

		await publish("did:web:appview.test", "Protocol Nerds");
		await database.db.update(communities).set({ hostRecordApp: "did:web:appview.test" });
		await publish("did:web:appview.test", "Protocol Friends");

		expect(await confirmed()).toBe("did:web:appview.test");

		await publish("did:web:other.example", "Protocol Friends");

		expect(await confirmed()).toBeNull();
	});

	it("merges settings into the same community row", async () => {
		await applyChange(
			deps,
			put(SPACES.profile, COMMUNITY, "social.colibri.beta.community", SELF, {
				$type: "social.colibri.beta.community",
				name: "Protocol Nerds",
				managingApp: "did:web:appview.test",
			}),
		);

		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.community.settings", SELF, {
				$type: "social.colibri.beta.community.settings",
				categoryOrder: [],
				requiresApprovalToJoin: true,
				labelers: ["did:plc:labeler"],
			}),
		);

		const [row] = await database.db.select().from(database.tables.communities);

		expect(row?.name).toBe("Protocol Nerds");
		expect(row?.requiresApproval).toBe(true);
		expect(row?.labelers).toEqual(["did:plc:labeler"]);
	});

	it("keeps the picture cid whether the record arrives as json or as lex", async () => {
		const record = {
			$type: "social.colibri.beta.community",
			name: "Protocol Nerds",
			managingApp: "did:web:appview.test",
			picture: jsonBlob(PICTURE_CID),
		};

		await applyChange(
			deps,
			put(SPACES.profile, COMMUNITY, "social.colibri.beta.community", SELF, record),
		);

		expect(skipped).toEqual([]);

		const [fromJson] = await database.db.select().from(database.tables.communities);

		expect(fromJson?.pictureCid).toBe(PICTURE_CID);

		await database.db.delete(database.tables.communities);

		await applyChange(
			deps,
			put(SPACES.profile, COMMUNITY, "social.colibri.beta.community", SELF, toLexForm(record)),
		);

		expect(skipped).toEqual([]);

		const [fromLex] = await database.db.select().from(database.tables.communities);

		expect(fromLex?.pictureCid).toBe(PICTURE_CID);
	});

	it("orders channels from the category that lists them", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "general",
			}),
		);

		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.category", "3lkcat1", {
				$type: "social.colibri.beta.category",
				name: "Text",
				channelOrder: ["3lkchannel1"],
			}),
		);

		const [row] = await database.db.select().from(database.tables.channels);

		expect(row?.name).toBe("general");
		expect(row?.category).toBe("3lkcat1");
		expect(row?.position).toBe(0);
	});

	it("places a channel projected after the category that lists it", async () => {
		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.category", "3lkcat1", {
				$type: "social.colibri.beta.category",
				name: "Staff",
				channelOrder: ["3lkchannel0", "3lkchannel1"],
				visibleToRoles: ["3lkrole2"],
			}),
		);

		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "general",
			}),
		);

		const [row] = await database.db.select().from(database.tables.channels);

		expect(row?.category).toBe("3lkcat1");
		expect(row?.position).toBe(1);
	});

	it("places an unplaced channel again when its record is projected once more", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "general",
			}),
		);

		await database.db.insert(database.tables.categories).values({
			community: COMMUNITY,
			rkey: "3lkcat1",
			name: "Text",
			channelOrder: ["3lkchannel1"],
		});

		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "general",
			}),
		);

		const [row] = await database.db.select().from(database.tables.channels);

		expect(row?.category).toBe("3lkcat1");
	});

	it("keeps the category of a channel that already has one", async () => {
		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.category", "3lkcat1", {
				$type: "social.colibri.beta.category",
				name: "Text",
				channelOrder: ["3lkchannel1"],
			}),
		);

		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "general",
			}),
		);

		await database.db.update(database.tables.channels).set({ category: "3lkcat2", position: 4 });

		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "renamed",
			}),
		);

		const [row] = await database.db.select().from(database.tables.channels);

		expect(row?.name).toBe("renamed");
		expect(row?.category).toBe("3lkcat2");
		expect(row?.position).toBe(4);
	});

	it("moves a channel out of a category that stops listing it", async () => {
		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "general",
			}),
		);

		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.category", "3lkcat1", {
				$type: "social.colibri.beta.category",
				name: "Text",
				channelOrder: ["3lkchannel1"],
			}),
		);

		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.category", "3lkcat1", {
				$type: "social.colibri.beta.category",
				name: "Text",
				channelOrder: [],
			}),
		);

		const [row] = await database.db.select().from(database.tables.channels);

		expect(row?.category).toBeNull();
	});

	it("orders the channels outside any category from the settings record", async () => {
		const second = channelSpace(COMMUNITY, "social.colibri.beta.channel.text", "3lkchannel2");

		const channels: Array<[string, string]> = [
			[TEXT_CHANNEL, "general"],
			[second, "random"],
		];

		for (const [space, name] of channels) {
			await applyChange(
				deps,
				put(space, COMMUNITY, "social.colibri.beta.channel", SELF, {
					$type: "social.colibri.beta.channel",
					name,
				}),
			);
		}

		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.community.settings", SELF, {
				$type: "social.colibri.beta.community.settings",
				categoryOrder: [],
				channelOrder: ["3lkchannel2", "3lkchannel1"],
				requiresApprovalToJoin: false,
			}),
		);

		const rows = await database.db.select().from(database.tables.channels);
		const positions = Object.fromEntries(rows.map((row) => [row.skey, row.position]));

		expect(positions).toEqual({ "3lkchannel1": 1, "3lkchannel2": 0 });
	});

	it("places a loose channel projected after the settings record that orders it", async () => {
		const settings = {
			$type: "social.colibri.beta.community.settings",
			categoryOrder: [],
			channelOrder: ["3lkchannel0", "3lkchannel1"],
			requiresApprovalToJoin: false,
		};

		await database.db.insert(database.tables.records).values({
			space: SPACES.configuration,
			author: COMMUNITY,
			collection: "social.colibri.beta.community.settings",
			rkey: SELF,
			cid: "bafytest",
			value: settings,
			indexedAt: NOW,
		});

		await applyChange(
			deps,
			put(
				SPACES.configuration,
				COMMUNITY,
				"social.colibri.beta.community.settings",
				SELF,
				settings,
			),
		);

		await applyChange(
			deps,
			put(TEXT_CHANNEL, COMMUNITY, "social.colibri.beta.channel", SELF, {
				$type: "social.colibri.beta.channel",
				name: "general",
			}),
		);

		const [row] = await database.db.select().from(database.tables.channels);

		expect(row?.category).toBeNull();
		expect(row?.position).toBe(1);
	});

	it("projects a category's permissions and announces them as an authz change", async () => {
		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.category", "3lkcat1", {
				$type: "social.colibri.beta.category",
				name: "Staff",
				channelOrder: [],
				allowedRoles: ["3lkrole1"],
				visibleToRoles: ["3lkrole2"],
				visibleToMembers: ["did:plc:guest"],
			}),
		);

		expect(skipped).toEqual([]);

		const [row] = await database.db.select().from(database.tables.categories);

		expect(row).toMatchObject({
			ownerOnly: false,
			allowedRoles: ["3lkrole1"],
			allowedMembers: [],
			visibleToRoles: ["3lkrole2"],
			visibleToMembers: ["did:plc:guest"],
		});

		expect(authzChanges).toContainEqual({
			community: COMMUNITY,
			collection: "social.colibri.beta.category",
		});
	});

	it("announces a member who joins or leaves as an authz change", async () => {
		const change = { community: COMMUNITY, collection: "social.colibri.beta.member" };

		await applyChange(
			deps,
			put(SPACES.members, COMMUNITY, "social.colibri.beta.member", MEMBER, {
				$type: "social.colibri.beta.member",
				subject: MEMBER,
				roles: [],
				joinedAt: NOW,
			}),
		);

		expect(authzChanges).toEqual([change]);

		await applyChange(deps, {
			space: SPACES.members,
			author: COMMUNITY,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.member", rkey: MEMBER }],
		});

		expect(await database.db.select().from(database.tables.members)).toEqual([]);
		expect(authzChanges).toEqual([change, change]);
	});
});

describe("default roles", () => {
	it("projects a default role as neither hoisted nor mentionable, whatever the record claims", async () => {
		await applyChange(
			deps,
			put(SPACES.members, COMMUNITY, "social.colibri.beta.role", "3lkmembers", {
				$type: "social.colibri.beta.role",
				name: "Members",
				permissions: ["thread.create"],
				position: 0,
				hoisted: true,
				mentionable: true,
				default: true,
			}),
		);

		expect(skipped).toEqual([]);

		const [row] = await database.db.select().from(database.tables.roles);

		expect(row).toMatchObject({ isDefault: true, hoisted: false, mentionable: false });
	});
});
