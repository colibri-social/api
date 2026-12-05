import { describe, expect, it } from "vitest";
import { COMMUNITY, category, channel, member } from "../test/authz-fixtures.js";
import {
	type ActorAuthz,
	BASELINE_PERMISSIONS,
	canPost,
	canReact,
	canRead,
	isPrivateScope,
	type RoleState,
	voiceCapabilities,
	voicePermissionKeys,
} from "./authz.js";

describe("category inheritance", () => {
	it("leaves a channel outside a category open", () => {
		expect(canRead(member("did:plc:b"), channel({ category: null }))).toBe(true);
	});

	it("makes an open channel in a private category private", () => {
		const state = channel({ category: category({ visibleToRoles: ["staff"] }) });

		expect(canRead(member("did:plc:a", ["staff"]), state)).toBe(true);
		expect(canRead(member("did:plc:b"), state)).toBe(false);
	});

	it("lets a channel's own visibility override the category's", () => {
		const state = channel({
			visibleToMembers: ["did:plc:b"],
			category: category({ visibleToRoles: ["staff"] }),
		});

		expect(canRead(member("did:plc:a", ["staff"]), state)).toBe(false);
		expect(canRead(member("did:plc:b"), state)).toBe(true);
	});

	it("inherits posting rules separately from visibility", () => {
		const state = channel({
			visibleToRoles: ["staff"],
			category: category({ allowedRoles: ["leads"] }),
		});

		expect(canRead(member("did:plc:a", ["staff"]), state)).toBe(true);
		expect(canPost(member("did:plc:a", ["staff"]), state)).toBe(false);
		expect(canPost(member("did:plc:c", ["staff", "leads"]), state)).toBe(true);
	});

	it("lets a channel's own posting rule override the category's", () => {
		const state = channel({
			allowedMembers: ["did:plc:a"],
			category: category({ ownerOnly: true }),
		});

		expect(canPost(member("did:plc:a"), state)).toBe(true);
	});

	it("reports a category as private only when it restricts reading", () => {
		expect(isPrivateScope(category({ ownerOnly: true }))).toBe(false);
		expect(isPrivateScope(category({ visibleToMembers: ["did:plc:a"] }))).toBe(true);
	});
});

describe("voice capabilities", () => {
	const ALL_VOICE = [
		"voice.speak",
		"voice.listen",
		"voice.camera",
		"voice.screenshare",
		"voice.chat",
	];

	const holder = (role: Partial<RoleState>): ActorAuthz => {
		return {
			...member("did:plc:a"),
			roles: [
				{
					rkey: "members",
					name: "Members",
					permissions: ALL_VOICE,
					position: 0,
					hoisted: false,
					mentionable: false,
					protected: false,
					isDefault: true,
					channelOverrides: [],
					...role,
				},
			],
		};
	};

	it("grants every capability the member's roles list", () => {
		expect(voiceCapabilities(holder({}), channel())).toEqual({
			speak: true,
			listen: true,
			camera: true,
			screenshare: true,
			chat: true,
		});
	});

	it("withholds every capability from a member with no roles", () => {
		expect(voicePermissionKeys(voiceCapabilities(member("did:plc:a"), channel()))).toEqual([]);
	});

	it("applies a channel override that denies a capability in that channel only", () => {
		const denied = holder({
			channelOverrides: [{ channel: "general", allow: [], deny: ["voice.speak", "voice.camera"] }],
		});

		expect(voicePermissionKeys(voiceCapabilities(denied, channel()))).toEqual([
			"voice.listen",
			"voice.screenshare",
			"voice.chat",
		]);

		expect(voiceCapabilities(denied, channel({ skey: "lounge" })).speak).toBe(true);
	});

	it("applies a channel override that allows a capability the role lacks", () => {
		const allowed = holder({
			permissions: [],
			channelOverrides: [{ channel: "general", allow: ["voice.chat"], deny: [] }],
		});

		expect(voicePermissionKeys(voiceCapabilities(allowed, channel()))).toEqual(["voice.chat"]);
	});

	it("grants an admin every capability whatever the overrides say", () => {
		const admin = holder({
			protected: true,
			permissions: [],
			channelOverrides: [{ channel: "general", allow: [], deny: ALL_VOICE }],
		});

		expect(voicePermissionKeys(voiceCapabilities(admin, channel()))).toEqual(ALL_VOICE);
	});
});

describe("message.react", () => {
	const everyone: RoleState = {
		rkey: "everyone",
		name: "everyone",
		permissions: [...BASELINE_PERMISSIONS],
		position: 0,
		hoisted: false,
		mentionable: false,
		protected: false,
		isDefault: true,
		channelOverrides: [],
	};

	const holder = (did: string): ActorAuthz => {
		return {
			actor: did,
			community: COMMUNITY,
			isOwner: false,
			isBanned: false,
			member: { did, roles: ["everyone"], joinedAt: "2026-10-01T00:00:00.000Z", nickname: null },
			roles: [everyone],
		};
	};

	it("is part of the baseline every member holds", () => {
		expect(BASELINE_PERMISSIONS).toContain("message.react");
		expect(canReact(member("did:plc:a"), channel())).toBe(true);
	});

	it("lets a react-only member react in a channel where sending is denied", () => {
		const readOnly = channel({
			overrides: [{ role: "everyone", allow: [], deny: ["message.send"] }],
		});

		expect(canPost(holder("did:plc:a"), readOnly)).toBe(false);
		expect(canReact(holder("did:plc:a"), readOnly)).toBe(true);
	});

	it("lets a send-only member post in a channel where reactions are denied", () => {
		const quiet = channel({
			category: category({
				overrides: [{ role: "everyone", allow: [], deny: ["message.react"] }],
			}),
		});

		expect(canPost(holder("did:plc:a"), quiet)).toBe(true);
		expect(canReact(holder("did:plc:a"), quiet)).toBe(false);
	});

	it("needs voice.chat in a voice channel", () => {
		const voice = channel({ voice: true, overrides: [] });
		const chatting = { ...everyone, permissions: [...BASELINE_PERMISSIONS, "voice.chat"] };

		expect(canReact(holder("did:plc:a"), voice)).toBe(false);
		expect(canReact({ ...holder("did:plc:b"), roles: [chatting] }, voice)).toBe(true);
	});

	it("follows a legacy posting allow list", () => {
		const announcements = channel({ allowedRoles: ["staff"] });

		expect(canReact(member("did:plc:a"), announcements)).toBe(false);
		expect(canReact(member("did:plc:b", ["staff"]), announcements)).toBe(true);
	});
});
