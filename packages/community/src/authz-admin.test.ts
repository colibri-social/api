import { describe, expect, it } from "vitest";
import { COMMUNITY, channel } from "../test/authz-fixtures.js";
import {
	type ActorAuthz,
	BASELINE_PERMISSIONS,
	canAttach,
	canAttachInThread,
	canPost,
	canRead,
	canReadThread,
	effectivePermissions,
	has,
	outranks,
	outranksPosition,
	type RoleState,
	type ThreadState,
} from "./authz.js";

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

const everyone = role("everyone", 0, [...BASELINE_PERMISSIONS], true);
const admins = role("admins", 5, ["community.admin"]);
const mods = role("mods", 3, ["channel.update", "message.send", "channel.view"]);
const owner = { ...role("owner", 1000, ["community.admin"]), protected: true };

const hidden = channel({
	overrides: [{ role: "everyone", allow: [], deny: ["channel.view", "message.send"] }],
});

const privateThread: ThreadState = {
	space: `at://${COMMUNITY}/space/thread`,
	skey: "thread",
	channel: "general",
	createdBy: "did:plc:someone",
	visibleToRoles: ["nobody"],
	visibleToMembers: [],
	closedAt: null,
	locked: false,
};

describe("administrator permission", () => {
	it("sees and posts in a channel the default role is denied", () => {
		const admin = holder("did:plc:admin", everyone, admins);

		expect(canRead(admin, hidden)).toBe(true);
		expect(canPost(admin, hidden)).toBe(true);
	});

	it("leaves a role without it bound by the default role's deny", () => {
		const mod = holder("did:plc:mod", everyone, mods);

		expect(canRead(mod, hidden)).toBe(false);
	});

	it("grants every permission except the owner-only ones", () => {
		const admin = holder("did:plc:admin", everyone, admins);
		const held = effectivePermissions(admin);

		expect(held).toContain("role.manage");
		expect(held).toContain("community.admin");
		expect(held).not.toContain("community.delete");
		expect(has(admin, "community.delete")).toBe(false);
	});

	it("reads private threads", () => {
		const admin = holder("did:plc:admin", everyone, admins);

		expect(canReadThread(admin, channel(), privateThread)).toBe(true);
		expect(canReadThread(holder("did:plc:a", everyone), channel(), privateThread)).toBe(false);
	});

	it("acts on every role below the owner role", () => {
		const admin = holder("did:plc:admin", everyone, admins);
		const roles = [everyone, mods, admins, owner];

		expect(outranksPosition(admin, 5, roles)).toBe(true);
		expect(outranksPosition(admin, 999, roles)).toBe(true);
		expect(outranksPosition(admin, 1000, roles)).toBe(false);
	});

	it("acts on members at the same level, never on owner role holders", () => {
		const admin = holder("did:plc:admin", everyone, admins);
		const peer = holder("did:plc:peer", everyone, admins);
		const coOwner = holder("did:plc:co-owner", everyone, owner);
		const roles = [everyone, mods, admins, owner];

		expect(outranks(admin, peer, roles)).toBe(true);
		expect(outranks(admin, coOwner, roles)).toBe(false);
	});

	it("keeps the strict hierarchy for members without the permission", () => {
		const moderator = holder("did:plc:mod", everyone, mods);
		const peer = holder("did:plc:peer", everyone, mods);
		const roles = [everyone, mods, admins, owner];

		expect(outranks(moderator, peer, roles)).toBe(false);
		expect(outranksPosition(moderator, 3, roles)).toBe(false);
	});

	it("does nothing for a banned member", () => {
		const admin = { ...holder("did:plc:admin", everyone, admins), isBanned: true };

		expect(has(admin, "role.manage")).toBe(false);
	});
});

describe("attach files permission", () => {
	const noFiles = channel({
		overrides: [{ role: "everyone", allow: [], deny: ["message.attach"] }],
	});

	it("is part of the default role's baseline", () => {
		const plain = holder("did:plc:a", everyone);

		expect(canAttach(plain, channel())).toBe(true);
	});

	it("can be denied per channel without blocking posting", () => {
		const plain = holder("did:plc:a", everyone);

		expect(canPost(plain, noFiles)).toBe(true);
		expect(canAttach(plain, noFiles)).toBe(false);
	});

	it("needs posting as well", () => {
		const plain = holder("did:plc:a", everyone);

		const readOnly = channel({
			overrides: [{ role: "everyone", allow: [], deny: ["message.send"] }],
		});

		expect(canAttach(plain, readOnly)).toBe(false);
	});

	it("follows the channel in threads", () => {
		const plain = holder("did:plc:a", everyone);
		const open = { ...privateThread, visibleToRoles: [] };

		expect(canAttachInThread(plain, channel(), open)).toBe(true);
		expect(canAttachInThread(plain, noFiles, open)).toBe(false);
	});

	it("is held by an administrator despite a deny", () => {
		expect(canAttach(holder("did:plc:admin", everyone, admins), noFiles)).toBe(true);
	});
});
