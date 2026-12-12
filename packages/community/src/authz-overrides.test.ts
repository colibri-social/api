import { describe, expect, it } from "vitest";
import { COMMUNITY, category, channel } from "../test/authz-fixtures.js";
import {
	type ActorAuthz,
	BASELINE_PERMISSIONS,
	canConnect,
	canPost,
	canReact,
	canRead,
	effectivePermissions,
	has,
	isPrivateChannel,
	isPrivateScope,
	type RoleState,
} from "./authz.js";

describe("permission overrides", () => {
	const role = (
		rkey: string,
		position: number,
		permissions: string[],
		isDefault = false,
	): RoleState => {
		return {
			rkey,
			name: rkey,
			permissions,
			position,
			hoisted: false,
			mentionable: false,
			protected: false,
			isDefault,
			channelOverrides: [],
		};
	};

	const everyone = role("everyone", 0, [...BASELINE_PERMISSIONS, "voice.speak"], true);
	const mods = role("mods", 3, ["thread.manage"]);
	const admins = role("admins", 5, []);

	const holder = (did: string, ...roles: RoleState[]): ActorAuthz => {
		return {
			actor: did,
			community: COMMUNITY,
			isOwner: false,
			isBanned: false,
			member: {
				did,
				roles: roles.map((entry) => entry.rkey),
				joinedAt: "2026-10-01T00:00:00.000Z",
				nickname: null,
			},
			roles,
		};
	};

	const readOnly = channel({
		overrides: [
			{ role: "everyone", allow: [], deny: ["message.send"] },
			{ role: "admins", allow: ["message.send"], deny: [] },
		],
	});

	it("lets a higher role's Allow beat the default role's Deny", () => {
		expect(canPost(holder("did:plc:a", everyone), readOnly)).toBe(false);
		expect(canPost(holder("did:plc:b", everyone, admins), readOnly)).toBe(true);
	});

	it("lets any role's Allow beat another role's Deny, whatever their rank", () => {
		const state = channel({
			overrides: [
				{ role: "mods", allow: ["message.send"], deny: [] },
				{ role: "admins", allow: [], deny: ["message.send"] },
			],
		});

		expect(canPost(holder("did:plc:a", everyone, mods), state)).toBe(true);
		expect(canPost(holder("did:plc:b", everyone, admins), state)).toBe(false);
		expect(canPost(holder("did:plc:c", everyone, mods, admins), state)).toBe(true);
	});

	it("applies the default role's override before every other role's", () => {
		const state = channel({
			overrides: [
				{ role: "everyone", allow: ["message.send"], deny: [] },
				{ role: "mods", allow: [], deny: ["message.send"] },
			],
		});

		expect(canPost(holder("did:plc:a", everyone), state)).toBe(true);
		expect(canPost(holder("did:plc:b", everyone, mods), state)).toBe(false);
	});

	it("lets a channel's role Allow lift a category's role Deny", () => {
		const state = channel({
			overrides: [{ role: "mods", allow: ["message.send"], deny: [] }],
			category: category({
				overrides: [{ role: "admins", allow: [], deny: ["message.send"] }],
			}),
		});

		expect(canPost(holder("did:plc:a", everyone, admins), state)).toBe(false);
		expect(canPost(holder("did:plc:b", everyone, mods, admins), state)).toBe(true);
	});

	it("lets a member override beat every role override", () => {
		const state = channel({
			overrides: [
				{ role: "everyone", allow: [], deny: ["message.send"] },
				{ role: "admins", allow: ["message.send"], deny: [] },
				{ member: "did:plc:a", allow: ["message.send"], deny: [] },
				{ member: "did:plc:b", allow: [], deny: ["message.send"] },
			],
		});

		expect(canPost(holder("did:plc:a", everyone), state)).toBe(true);
		expect(canPost(holder("did:plc:b", everyone, admins), state)).toBe(false);
	});

	it("lets the channel's answer beat the category's", () => {
		const state = channel({
			overrides: [{ role: "everyone", allow: ["channel.view"], deny: [] }],
			category: category({
				overrides: [{ role: "everyone", allow: [], deny: ["channel.view", "message.send"] }],
			}),
		});

		expect(canRead(holder("did:plc:a", everyone), state)).toBe(true);
		expect(canPost(holder("did:plc:a", everyone), state)).toBe(false);
	});

	it("falls through Inherit to the category, then to the role permissions", () => {
		const state = channel({
			overrides: [],
			category: category({
				overrides: [{ role: "everyone", allow: [], deny: ["voice.speak"] }],
			}),
		});

		expect(has(holder("did:plc:a", everyone), "voice.speak", state)).toBe(false);
		expect(has(holder("did:plc:a", everyone), "message.send", state)).toBe(true);
		expect(has(holder("did:plc:a", everyone), "thread.manage", state)).toBe(false);
		expect(has(holder("did:plc:b", everyone, mods), "thread.manage", state)).toBe(true);
	});

	it("withholds every other permission in a channel the member can't view", () => {
		const state = channel({
			overrides: [{ role: "everyone", allow: ["message.send"], deny: ["channel.view"] }],
		});

		expect(effectivePermissions(holder("did:plc:a", everyone), state)).toEqual([]);
	});

	it("keeps voice capabilities for a member admitted through a move grant", () => {
		const hidden = channel({
			voice: true,
			overrides: [{ role: "everyone", allow: [], deny: ["channel.view"] }],
		});

		expect(has(holder("did:plc:a", everyone), "voice.speak", hidden)).toBe(false);

		expect(has(holder("did:plc:a", everyone), "voice.speak", hidden, { admitted: true })).toBe(
			true,
		);
	});

	it("ignores the legacy audience once a scope has overrides", () => {
		const state = channel({ overrides: [], visibleToRoles: ["staff"], ownerOnly: true });

		expect(canRead(holder("did:plc:a", everyone), state)).toBe(true);
		expect(canPost(holder("did:plc:a", everyone), state)).toBe(true);
	});

	it("needs channel.view and the posting key from the role permissions", () => {
		const bare = role("everyone", 0, [], true);

		expect(canRead(holder("did:plc:a", bare), channel({ overrides: [] }))).toBe(false);
		expect(canPost(holder("did:plc:a", everyone), channel({ overrides: [] }))).toBe(true);
	});

	it("needs voice.chat and message.send to post in a voice channel's chat", () => {
		const chatting = role("everyone", 0, [...BASELINE_PERMISSIONS, "voice.chat"], true);
		const voice = channel({ overrides: [], voice: true });

		const readOnly = channel({
			voice: true,
			overrides: [{ role: "everyone", allow: [], deny: ["message.send"] }],
		});

		const listening = channel({
			voice: true,
			overrides: [{ role: "everyone", allow: [], deny: ["voice.connect"] }],
		});

		expect(canPost(holder("did:plc:a", everyone), voice)).toBe(false);
		expect(canPost(holder("did:plc:a", chatting), voice)).toBe(true);
		expect(canPost(holder("did:plc:a", chatting), readOnly)).toBe(false);
		expect(canReact(holder("did:plc:a", chatting), readOnly)).toBe(true);
		expect(has(holder("did:plc:a", chatting), "voice.chat", readOnly)).toBe(true);
		expect(canPost(holder("did:plc:a", chatting), listening)).toBe(true);
		expect(canConnect(holder("did:plc:a", chatting), listening)).toBe(false);
	});

	it("restricts joining and chat posting through a legacy voice allow list", () => {
		const chatting = role("everyone", 0, [...BASELINE_PERMISSIONS, "voice.chat"], true);
		const staff = role("staff", 2, []);
		const stage = channel({ voice: true, allowedRoles: ["staff"] });

		expect(canPost(holder("did:plc:a", chatting), stage)).toBe(false);
		expect(canConnect(holder("did:plc:a", chatting), stage)).toBe(false);
		expect(canPost(holder("did:plc:b", chatting, staff), stage)).toBe(true);
		expect(canConnect(holder("did:plc:b", chatting, staff), stage)).toBe(true);
	});

	it("gives the owner and owner-role holders everything and banned members nothing", () => {
		const locked = channel({
			overrides: [{ role: "everyone", allow: [], deny: ["channel.view"] }],
		});

		const owners = { ...role("owners", 9, []), protected: true };

		expect(canPost({ ...holder("did:plc:a"), isOwner: true }, locked)).toBe(true);
		expect(canPost(holder("did:plc:b", everyone, owners), locked)).toBe(true);
		expect(canRead({ ...holder("did:plc:c", everyone), isBanned: true }, channel())).toBe(false);
	});

	it("marks a channel private when the default role is denied channel.view", () => {
		const hiddenCategory = category({
			overrides: [{ role: "everyone", allow: [], deny: ["channel.view"] }],
		});

		expect(isPrivateChannel(channel({ overrides: [] }), "everyone")).toBe(false);

		expect(isPrivateChannel(channel({ overrides: [], category: hiddenCategory }), "everyone")).toBe(
			true,
		);

		expect(
			isPrivateChannel(
				channel({
					overrides: [{ role: "everyone", allow: ["channel.view"], deny: [] }],
					category: hiddenCategory,
				}),
				"everyone",
			),
		).toBe(false);

		expect(isPrivateScope(hiddenCategory, "everyone")).toBe(true);
	});

	it("hides every channel when the default role lacks channel.view and no override grants it", () => {
		const hidden = role("everyone", 0, [], true);
		const plain = holder("did:plc:a", hidden);
		const general = channel({ overrides: [] });

		expect(canRead(plain, general)).toBe(false);
		expect(canPost(plain, general)).toBe(false);
		expect(canRead(holder("did:plc:b", hidden, mods), general)).toBe(false);

		const granted = channel({
			overrides: [{ role: "everyone", allow: ["channel.view"], deny: [] }],
		});

		expect(canRead(plain, granted)).toBe(true);
	});
});
