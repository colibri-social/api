import { SELF, toLexForm } from "@colibri-social/lexicons";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyChange } from "./apply.js";
import {
	COMMUNITY,
	closeProjectionFixture,
	database,
	deps,
	jsonBlob,
	openProjectionFixture,
	PICTURE_CID,
	put,
	SPACES,
	skipped,
} from "./apply-test-helpers.js";

beforeEach(openProjectionFixture);
afterEach(closeProjectionFixture);

describe("role badges", () => {
	const roleWithBadge = (badge: Record<string, unknown>) => {
		return {
			$type: "social.colibri.beta.role",
			name: "Moderator",
			permissions: [],
			position: 10,
			badge,
		};
	};

	it("projects an icon badge", async () => {
		await applyChange(
			deps,
			put(
				SPACES.members,
				COMMUNITY,
				"social.colibri.beta.role",
				"3lkrole1",
				roleWithBadge({
					$type: "social.colibri.beta.role#iconBadge",
					icon: "shield-check",
					color: "#76c4e5",
				}),
			),
		);

		expect(skipped).toEqual([]);

		const [row] = await database.db.select().from(database.tables.roles);

		expect(row?.badge).toEqual({ kind: "icon", icon: "shield-check", color: "#76c4e5" });
	});

	it("projects an image badge whether the record arrives as json or as lex", async () => {
		const record = roleWithBadge({
			$type: "social.colibri.beta.role#imageBadge",
			image: jsonBlob(PICTURE_CID, "image/webp"),
		});

		await applyChange(
			deps,
			put(SPACES.members, COMMUNITY, "social.colibri.beta.role", "3lkrole1", record),
		);

		expect(skipped).toEqual([]);

		const [fromJson] = await database.db.select().from(database.tables.roles);

		expect(fromJson?.badge).toEqual({
			kind: "image",
			cid: PICTURE_CID,
			mimeType: "image/webp",
			size: 1234,
		});

		await database.db.delete(database.tables.roles);

		await applyChange(
			deps,
			put(SPACES.members, COMMUNITY, "social.colibri.beta.role", "3lkrole1", toLexForm(record)),
		);

		expect(skipped).toEqual([]);

		const [fromLex] = await database.db.select().from(database.tables.roles);

		expect(fromLex?.badge).toEqual({
			kind: "image",
			cid: PICTURE_CID,
			mimeType: "image/webp",
			size: 1234,
		});
	});

	it("clears the badge when the record drops it", async () => {
		await applyChange(
			deps,
			put(
				SPACES.members,
				COMMUNITY,
				"social.colibri.beta.role",
				"3lkrole1",
				roleWithBadge({ $type: "social.colibri.beta.role#iconBadge", icon: "star" }),
			),
		);

		await applyChange(
			deps,
			put(SPACES.members, COMMUNITY, "social.colibri.beta.role", "3lkrole1", {
				$type: "social.colibri.beta.role",
				name: "Moderator",
				permissions: [],
				position: 10,
			}),
		);

		const [row] = await database.db.select().from(database.tables.roles);

		expect(row?.badge).toBeNull();
	});

	it("ignores a badge kind it does not know", async () => {
		await applyChange(
			deps,
			put(
				SPACES.members,
				COMMUNITY,
				"social.colibri.beta.role",
				"3lkrole1",
				roleWithBadge({ $type: "social.colibri.beta.role#stickerBadge", sticker: "x" }),
			),
		);

		const [row] = await database.db.select().from(database.tables.roles);

		expect(row?.name).toBe("Moderator");
		expect(row?.badge).toBeNull();
	});

	it("projects a Unicode emoji badge and a custom emoji badge", async () => {
		const uri = `at://${COMMUNITY}/blue.moji.collection.item/parrot`;

		await applyChange(
			deps,
			put(
				SPACES.members,
				COMMUNITY,
				"social.colibri.beta.role",
				"3lkrole1",
				roleWithBadge({ $type: "social.colibri.beta.role#emojiBadge", emoji: "🦜" }),
			),
		);

		await applyChange(
			deps,
			put(
				SPACES.members,
				COMMUNITY,
				"social.colibri.beta.role",
				"3lkrole2",
				roleWithBadge({
					$type: "social.colibri.beta.role#emojiBadge",
					customEmoji: { uri, cid: PICTURE_CID },
				}),
			),
		);

		expect(skipped).toEqual([]);

		const rows = await database.db.select().from(database.tables.roles);

		expect(rows.find((row) => row.rkey === "3lkrole1")?.badge).toEqual({
			kind: "emoji",
			emoji: "🦜",
		});

		expect(rows.find((row) => row.rkey === "3lkrole2")?.badge).toEqual({
			kind: "customEmoji",
			uri,
			cid: PICTURE_CID,
		});
	});

	it("drops an emoji badge that holds no emoji", async () => {
		await applyChange(
			deps,
			put(
				SPACES.members,
				COMMUNITY,
				"social.colibri.beta.role",
				"3lkrole1",
				roleWithBadge({ $type: "social.colibri.beta.role#emojiBadge", emoji: "x" }),
			),
		);

		const [row] = await database.db.select().from(database.tables.roles);

		expect(row?.name).toBe("Moderator");
		expect(row?.badge).toBeNull();
	});
});

describe("custom emoji policy", () => {
	it("projects the policy from the settings record and resets it when the record goes", async () => {
		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.community.settings", SELF, {
				$type: "social.colibri.beta.community.settings",
				categoryOrder: [],
				requiresApprovalToJoin: false,
				customEmoji: "local",
			}),
		);

		const [local] = await database.db.select().from(database.tables.communities);

		expect(local?.customEmoji).toBe("local");

		await applyChange(deps, {
			space: SPACES.configuration,
			author: COMMUNITY,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.community.settings", rkey: SELF }],
		});

		const [reset] = await database.db.select().from(database.tables.communities);

		expect(reset?.customEmoji).toBe("all");
	});

	it("reads an unknown policy as all", async () => {
		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.community.settings", SELF, {
				$type: "social.colibri.beta.community.settings",
				categoryOrder: [],
				requiresApprovalToJoin: false,
				customEmoji: "sparkly",
			}),
		);

		const [row] = await database.db.select().from(database.tables.communities);

		expect(row?.customEmoji).toBe("all");
	});
});

describe("handle chip setting", () => {
	it("projects the setting from the settings record and resets it when the record goes", async () => {
		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.community.settings", SELF, {
				$type: "social.colibri.beta.community.settings",
				categoryOrder: [],
				requiresApprovalToJoin: false,
				handleChip: "host",
			}),
		);

		const [host] = await database.db.select().from(database.tables.communities);

		expect(host?.handleChip).toBe("host");

		await applyChange(deps, {
			space: SPACES.configuration,
			author: COMMUNITY,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.community.settings", rkey: SELF }],
		});

		const [reset] = await database.db.select().from(database.tables.communities);

		expect(reset?.handleChip).toBe("owner");
	});

	it("reads an unknown value as owner", async () => {
		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.community.settings", SELF, {
				$type: "social.colibri.beta.community.settings",
				categoryOrder: [],
				requiresApprovalToJoin: false,
				handleChip: "sparkly",
			}),
		);

		const [row] = await database.db.select().from(database.tables.communities);

		expect(row?.handleChip).toBe("owner");
	});
});

describe("name colour override", () => {
	it("projects the override from the settings record and resets it when the record goes", async () => {
		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.community.settings", SELF, {
				$type: "social.colibri.beta.community.settings",
				categoryOrder: [],
				requiresApprovalToJoin: false,
				overrideUserNameColors: true,
			}),
		);

		const [on] = await database.db.select().from(database.tables.communities);

		expect(on?.overrideUserNameColors).toBe(true);

		await applyChange(deps, {
			space: SPACES.configuration,
			author: COMMUNITY,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.community.settings", rkey: SELF }],
		});

		const [off] = await database.db.select().from(database.tables.communities);

		expect(off?.overrideUserNameColors).toBe(false);
	});

	it("defaults the override to false", async () => {
		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.community.settings", SELF, {
				$type: "social.colibri.beta.community.settings",
				categoryOrder: [],
				requiresApprovalToJoin: false,
			}),
		);

		const [row] = await database.db.select().from(database.tables.communities);

		expect(row?.overrideUserNameColors).toBe(false);
	});
});

describe("owner badge setting", () => {
	it("projects hideOwnerBadge from the settings record and resets it when the record goes", async () => {
		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.community.settings", SELF, {
				$type: "social.colibri.beta.community.settings",
				categoryOrder: [],
				requiresApprovalToJoin: false,
				hideOwnerBadge: true,
			}),
		);

		const [on] = await database.db.select().from(database.tables.communities);

		expect(on?.hideOwnerBadge).toBe(true);

		await applyChange(deps, {
			space: SPACES.configuration,
			author: COMMUNITY,
			puts: [],
			deletes: [{ collection: "social.colibri.beta.community.settings", rkey: SELF }],
		});

		const [off] = await database.db.select().from(database.tables.communities);

		expect(off?.hideOwnerBadge).toBe(false);
	});

	it("defaults hideOwnerBadge to false", async () => {
		await applyChange(
			deps,
			put(SPACES.configuration, COMMUNITY, "social.colibri.beta.community.settings", SELF, {
				$type: "social.colibri.beta.community.settings",
				categoryOrder: [],
				requiresApprovalToJoin: false,
			}),
		);

		const [row] = await database.db.select().from(database.tables.communities);

		expect(row?.hideOwnerBadge).toBe(false);
	});
});
