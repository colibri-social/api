import { COLLECTIONS, SPACE_TYPES } from "@colibri-social/lexicons";
import { describe, expect, it } from "vitest";
import { decideSpaceAccess, type SpaceAccess } from "./access.js";
import {
	type ActorAuthz,
	BASELINE_PERMISSIONS,
	type ChannelState,
	canCloseThread,
	canDeleteThread,
	canLockThread,
	canPost,
	canRead,
	canRenameThread,
	effectivePermissions,
	has,
	highestPosition,
	isAdmin,
	outranks,
	outranksPosition,
	type RoleState,
	type ThreadState,
} from "./authz.js";

const COMMUNITY = "did:plc:community";
const ACTOR = "did:plc:actor";
const OTHER = "did:plc:other";

const role = (overrides: Partial<RoleState> = {}): RoleState => {
	return {
		rkey: "3lkrole",
		name: "Role",
		permissions: [],
		position: 1,
		hoisted: false,
		mentionable: false,
		protected: false,
		isDefault: false,
		channelOverrides: [],
		...overrides,
	};
};

const authz = (overrides: Partial<ActorAuthz> = {}): ActorAuthz => {
	return {
		actor: ACTOR,
		community: COMMUNITY,
		isOwner: false,
		isBanned: false,
		member: { did: ACTOR, roles: [], joinedAt: "2026-01-01T00:00:00.000Z", nickname: null },
		roles: [],
		baseline: BASELINE_PERMISSIONS,
		...overrides,
	};
};

const stranger = () => {
	return authz({ member: null });
};

const channel = (overrides: Partial<ChannelState> = {}): ChannelState => {
	return {
		space: "at://did:plc:community/space/social.colibri.beta.channel.text/3lkchan",
		skey: "3lkchan",
		ownerOnly: false,
		allowedRoles: [],
		allowedMembers: [],
		visibleToRoles: [],
		visibleToMembers: [],
		...overrides,
	};
};

describe("permissions", () => {
	it("grants the community itself everything", () => {
		const owner = authz({ isOwner: true });

		expect(has(owner, "community.delete")).toBe(true);
		expect(effectivePermissions(owner)).toContain("role.manage");
	});

	it("grants nothing to a member with no roles", () => {
		expect(has(authz(), "member.kick")).toBe(false);
		expect(effectivePermissions(authz({ baseline: [] }))).toEqual([]);
		expect(effectivePermissions(authz())).toEqual([...BASELINE_PERMISSIONS]);
	});

	it("grants a permission listed on any held role", () => {
		expect(has(authz({ roles: [role({ permissions: ["member.kick"] })] }), "member.kick")).toBe(
			true,
		);
	});

	it("lets a channel override grant a permission the base role lacks", () => {
		const scoped = authz({
			roles: [
				role({ channelOverrides: [{ channel: "3lkchan", allow: ["label.apply"], deny: [] }] }),
			],
		});

		expect(has(scoped, "label.apply")).toBe(false);
		expect(has(scoped, "label.apply", channel())).toBe(true);
	});

	it("lets a channel override deny a permission the base role grants", () => {
		const scoped = authz({
			roles: [
				role({
					permissions: ["label.apply"],
					channelOverrides: [{ channel: "3lkchan", allow: [], deny: ["label.apply"] }],
				}),
			],
		});

		expect(has(scoped, "label.apply")).toBe(true);
		expect(has(scoped, "label.apply", channel())).toBe(false);
	});

	it("lets deny beat allow when two roles disagree in the same channel", () => {
		const conflicted = authz({
			roles: [
				role({
					rkey: "a",
					channelOverrides: [{ channel: "3lkchan", allow: ["label.apply"], deny: [] }],
				}),
				role({
					rkey: "b",
					channelOverrides: [{ channel: "3lkchan", allow: [], deny: ["label.apply"] }],
				}),
			],
		});

		expect(has(conflicted, "label.apply", channel())).toBe(false);
	});

	it("ignores an override belonging to another channel", () => {
		const scoped = authz({
			roles: [
				role({
					permissions: ["label.apply"],
					channelOverrides: [{ channel: "3lkother", allow: [], deny: ["label.apply"] }],
				}),
			],
		});

		expect(has(scoped, "label.apply", channel())).toBe(true);
	});

	it("grants everything to a holder of the protected role, whatever it lists", () => {
		const owner = authz({ roles: [role({ protected: true, permissions: [] })] });

		expect(has(owner, "community.delete")).toBe(true);
		expect(has(owner, "thread.create")).toBe(true);
		expect(effectivePermissions(owner)).toEqual(expect.arrayContaining(["thread.create"]));
	});

	it("grants nothing to a banned actor, whatever roles they still hold", () => {
		const banned = authz({ isBanned: true, roles: [role({ permissions: ["community.manage"] })] });

		expect(has(banned, "community.manage")).toBe(false);
	});
});

describe("hierarchy", () => {
	it("treats a protected role holder as an admin", () => {
		expect(isAdmin(authz({ roles: [role({ protected: true })] }))).toBe(true);
		expect(isAdmin(authz({ roles: [role()] }))).toBe(false);
	});

	it("puts the community above every role", () => {
		expect(highestPosition(authz({ isOwner: true }))).toBe(Number.POSITIVE_INFINITY);

		expect(outranks(authz({ isOwner: true }), authz({ roles: [role({ position: 9999 })] }))).toBe(
			true,
		);
	});

	it("refuses to let anyone outrank the community", () => {
		expect(outranks(authz({ roles: [role({ position: 9999 })] }), authz({ isOwner: true }))).toBe(
			false,
		);
	});

	it("requires a strictly higher position to act on someone", () => {
		const high = authz({ roles: [role({ position: 5 })] });
		const same = authz({ actor: OTHER, roles: [role({ rkey: "b", position: 5 })] });
		const low = authz({ actor: OTHER, roles: [role({ rkey: "c", position: 4 })] });

		expect(outranks(high, same)).toBe(false);
		expect(outranks(high, low)).toBe(true);
	});

	it("lets anyone with a role outrank someone with none", () => {
		expect(outranks(authz({ roles: [role({ position: 1 })] }), authz({ actor: OTHER }))).toBe(true);

		expect(outranks(authz(), authz({ actor: OTHER }))).toBe(false);
	});

	it("compares against a bare position for role edits", () => {
		expect(outranksPosition(authz({ roles: [role({ position: 5 })] }), 4)).toBe(true);
		expect(outranksPosition(authz({ roles: [role({ position: 5 })] }), 5)).toBe(false);
		expect(outranksPosition(authz(), 0)).toBe(false);
	});
});

describe("channel visibility", () => {
	it("lets every member read a channel with no visibility list", () => {
		expect(canRead(authz(), channel())).toBe(true);
	});

	it("keeps a read-only announcement channel readable by everyone", () => {
		const announcements = channel({ allowedRoles: ["3lkadmin"] });

		expect(canRead(authz(), announcements)).toBe(true);
		expect(canPost(authz(), announcements)).toBe(false);
	});

	it("hides a private channel from members outside its lists", () => {
		const private_ = channel({ visibleToRoles: ["3lksecret"] });

		expect(canRead(authz(), private_)).toBe(false);
		expect(canRead(authz({ roles: [role({ rkey: "3lksecret" })] }), private_)).toBe(true);
	});

	it("admits a named member to a private channel without a role", () => {
		expect(canRead(authz(), channel({ visibleToMembers: [ACTOR] }))).toBe(true);
	});

	it("admits an admin to every channel", () => {
		const admin = authz({ roles: [role({ protected: true })] });

		expect(canRead(admin, channel({ visibleToRoles: ["3lksecret"] }))).toBe(true);
	});

	it("admits nobody who is not a member", () => {
		expect(canRead(stranger(), channel())).toBe(false);
	});

	it("admits nobody who is banned", () => {
		expect(canRead(authz({ isBanned: true }), channel())).toBe(false);
	});
});

describe("posting", () => {
	it("lets an unrestricted member post", () => {
		expect(canPost(authz(), channel())).toBe(true);
	});

	it("locks an owner-only channel to admins", () => {
		expect(canPost(authz(), channel({ ownerOnly: true }))).toBe(false);

		expect(
			canPost(authz({ roles: [role({ protected: true })] }), channel({ ownerOnly: true })),
		).toBe(true);
	});

	it("honours an allow-list by role and by member", () => {
		expect(canPost(authz(), channel({ allowedRoles: ["3lkspeaker"] }))).toBe(false);

		expect(
			canPost(
				authz({ roles: [role({ rkey: "3lkspeaker" })] }),
				channel({ allowedRoles: ["3lkspeaker"] }),
			),
		).toBe(true);

		expect(canPost(authz(), channel({ allowedMembers: [ACTOR] }))).toBe(true);
	});

	it("never lets someone post where they cannot read", () => {
		expect(
			canPost(authz(), channel({ visibleToRoles: ["3lksecret"], allowedMembers: [ACTOR] })),
		).toBe(false);
	});
});

describe("space access decisions", () => {
	const decide = (
		spaceType: string,
		state: ActorAuthz,
		options: Partial<{
			profileIsPublic: boolean;
			channel: ChannelState | null;
			thread: ThreadState | null;
			access: SpaceAccess;
		}> = {},
	) => {
		return decideSpaceAccess({
			spaceType,
			authz: state,
			visibility: { profileIsPublic: options.profileIsPublic ?? true },
			channel: options.channel ?? null,
			thread: options.thread ?? null,
			access: options.access,
		});
	};

	const thread = (overrides: Partial<ThreadState> = {}): ThreadState => {
		return {
			space: "at://did:plc:community/space/social.colibri.beta.channel.thread/3lkthread",
			skey: "3lkthread",
			channel: "at://did:plc:community/space/social.colibri.beta.channel.text/3lkchan",
			createdBy: ACTOR,
			visibleToRoles: [],
			visibleToMembers: [],
			closedAt: null,
			locked: false,
			lockedAt: null,
			...overrides,
		};
	};

	it("lets a member read a thread beside a channel they can read", () => {
		expect(
			decide(SPACE_TYPES.channelThread, authz(), { channel: channel(), thread: thread() })
				.authorized,
		).toBe(true);
	});

	it("refuses a thread whose channel the member cannot read", () => {
		expect(
			decide(SPACE_TYPES.channelThread, authz(), {
				channel: channel({ visibleToRoles: ["3lkinsiders"] }),
				thread: thread(),
			}).authorized,
		).toBe(false);
	});

	it("refuses a private thread to a member outside its list", () => {
		expect(
			decide(SPACE_TYPES.channelThread, authz(), {
				channel: channel(),
				thread: thread({ visibleToMembers: [OTHER] }),
			}).authorized,
		).toBe(false);
	});

	it("lets a named member read a private thread", () => {
		expect(
			decide(SPACE_TYPES.channelThread, authz(), {
				channel: channel(),
				thread: thread({ visibleToMembers: [ACTOR] }),
			}).authorized,
		).toBe(true);
	});

	it("refuses writes to a thread whose channel is read-only for the member", () => {
		const readOnly = { channel: channel({ ownerOnly: true }), thread: thread() };

		expect(
			decide(SPACE_TYPES.channelThread, authz(), { ...readOnly, access: "write" }).authorized,
		).toBe(false);

		expect(decide(SPACE_TYPES.channelThread, authz(), readOnly).authorized).toBe(true);
	});

	it("refuses writes to a locked thread for members who don't manage threads", () => {
		const locked = { channel: channel(), thread: thread({ locked: true }) };

		expect(
			decide(SPACE_TYPES.channelThread, authz(), { ...locked, access: "write" }).authorized,
		).toBe(false);

		expect(decide(SPACE_TYPES.channelThread, authz(), locked).authorized).toBe(true);
	});

	it("lets thread managers write to a locked thread", () => {
		const moderator = authz({ roles: [role({ permissions: ["thread.manage"] })] });

		expect(
			decide(SPACE_TYPES.channelThread, moderator, {
				channel: channel(),
				thread: thread({ locked: true }),
				access: "write",
			}).authorized,
		).toBe(true);
	});

	it("keeps a closed thread writable", () => {
		expect(
			decide(SPACE_TYPES.channelThread, authz(), {
				channel: channel(),
				thread: thread({ closedAt: "2026-01-02T00:00:00.000Z" }),
				access: "write",
			}).authorized,
		).toBe(true);
	});

	it("refuses a thread that has no record yet", () => {
		expect(decide(SPACE_TYPES.channelThread, authz(), { channel: channel() }).authorized).toBe(
			false,
		);
	});

	it("lets anyone read a public profile", () => {
		expect(decide(SPACE_TYPES.communityProfile, stranger()).authorized).toBe(true);
	});

	it("restricts a private community's profile to members", () => {
		expect(
			decide(SPACE_TYPES.communityProfile, stranger(), { profileIsPublic: false }).authorized,
		).toBe(false);

		expect(
			decide(SPACE_TYPES.communityProfile, authz(), { profileIsPublic: false }).authorized,
		).toBe(true);
	});

	it("restricts configuration and members to members", () => {
		for (const type of [SPACE_TYPES.communityConfiguration, SPACE_TYPES.communityMembers]) {
			expect(decide(type, stranger()).authorized).toBe(false);
			expect(decide(type, authz()).authorized).toBe(true);
		}
	});

	it("restricts the moderation log to holders of moderation.viewLog", () => {
		expect(decide(SPACE_TYPES.communityModeration, authz()).authorized).toBe(false);

		expect(
			decide(
				SPACE_TYPES.communityModeration,
				authz({ roles: [role({ permissions: ["moderation.viewLog"] })] }),
			).authorized,
		).toBe(true);
	});

	it("refuses a channel it cannot find, rather than guessing", () => {
		expect(decide(SPACE_TYPES.channelText, authz(), { channel: null }).authorized).toBe(false);
	});

	it("follows channel visibility for a channel space", () => {
		expect(decide(SPACE_TYPES.channelText, authz(), { channel: channel() }).authorized).toBe(true);

		expect(
			decide(SPACE_TYPES.channelText, authz(), {
				channel: channel({ visibleToRoles: ["3lksecret"] }),
			}).authorized,
		).toBe(false);
	});

	it("requires voice.chat to read a voice channel's chat", () => {
		const voice = channel({ skey: "3lkvoice" });
		const chatting = authz({ roles: [role({ permissions: ["voice.chat"] })] });

		const denied = authz({
			roles: [
				role({
					permissions: ["voice.chat"],
					channelOverrides: [{ channel: "3lkvoice", allow: [], deny: ["voice.chat"] }],
				}),
			],
		});

		expect(decide(SPACE_TYPES.channelVoice, chatting, { channel: voice }).authorized).toBe(true);
		expect(decide(SPACE_TYPES.channelVoice, authz(), { channel: voice }).authorized).toBe(false);
		expect(decide(SPACE_TYPES.channelVoice, denied, { channel: voice }).authorized).toBe(false);
		expect(decide(SPACE_TYPES.channelText, authz(), { channel: voice }).authorized).toBe(true);
	});

	it("refuses a voice channel's chat to a member who cannot read the channel", () => {
		const hidden = channel({ skey: "3lkvoice", visibleToRoles: ["3lksecret"] });
		const chatting = authz({ roles: [role({ permissions: ["voice.chat"] })] });

		expect(decide(SPACE_TYPES.channelVoice, chatting, { channel: hidden }).authorized).toBe(false);
	});

	it("always admits the community itself", () => {
		const owner = authz({ isOwner: true });

		expect(decide(SPACE_TYPES.communityModeration, owner).authorized).toBe(true);
		expect(decide(SPACE_TYPES.channelText, owner, { channel: null }).authorized).toBe(true);
	});

	it("refuses a banned member every space", () => {
		const banned = authz({ isBanned: true });

		for (const type of Object.values(SPACE_TYPES)) {
			expect(decide(type, banned, { channel: channel() }).authorized).toBe(false);
		}
	});

	it("refuses an unrecognised space type", () => {
		expect(
			decide("com.example.something", authz({ roles: [role({ protected: true })] })).authorized,
		).toBe(false);
	});
});

describe("write access decisions", () => {
	const decide = (
		spaceType: string,
		state: ActorAuthz,
		options: Partial<{ channel: ChannelState | null; thread: ThreadState | null }> = {},
	) => {
		return decideSpaceAccess({
			spaceType,
			authz: state,
			visibility: { profileIsPublic: true },
			channel: options.channel ?? null,
			thread: options.thread ?? null,
			access: "write",
		});
	};

	const thread = (overrides: Partial<ThreadState> = {}): ThreadState => {
		return {
			space: "at://did:plc:community/space/social.colibri.beta.channel.thread/3lkthread",
			skey: "3lkthread",
			channel: "at://did:plc:community/space/social.colibri.beta.channel.text/3lkchan",
			createdBy: ACTOR,
			visibleToRoles: [],
			visibleToMembers: [],
			closedAt: null,
			locked: false,
			lockedAt: null,
			...overrides,
		};
	};

	it("leaves the community's own spaces to the community", () => {
		for (const type of [
			SPACE_TYPES.communityProfile,
			SPACE_TYPES.communityConfiguration,
			SPACE_TYPES.communityMembers,
			SPACE_TYPES.communityModeration,
		]) {
			expect(
				decide(type, authz({ roles: [role({ permissions: ["community.manage"] })] })).authorized,
			).toBe(false);

			expect(decide(type, authz({ isOwner: true })).authorized).toBe(true);
		}
	});

	it("lets a member post in a channel they may read and post in", () => {
		expect(decide(SPACE_TYPES.channelText, authz(), { channel: channel() }).authorized).toBe(true);
	});

	it("requires voice.chat to post in a voice channel's chat", () => {
		const voice = channel({ skey: "3lkvoice", voice: true });
		const chatting = authz({ roles: [role({ permissions: ["voice.chat"] })] });
		const readOnly = channel({ skey: "3lkvoice", voice: true, ownerOnly: true });

		expect(decide(SPACE_TYPES.channelVoice, chatting, { channel: voice }).authorized).toBe(true);
		expect(decide(SPACE_TYPES.channelVoice, authz(), { channel: voice }).authorized).toBe(false);

		expect(decide(SPACE_TYPES.channelVoice, chatting, { channel: readOnly }).authorized).toBe(
			false,
		);
	});

	it("requires message.send to post in a voice channel's chat", () => {
		const readOnly = channel({
			skey: "3lkvoice",
			voice: true,
			overrides: [{ role: "3lkrole", allow: [], deny: ["message.send"] }],
		});

		const chatting = authz({ roles: [role({ permissions: ["voice.chat"] })] });

		const decideAs = (access: SpaceAccess, collection?: string) => {
			return decideSpaceAccess({
				spaceType: SPACE_TYPES.channelVoice,
				authz: chatting,
				visibility: { profileIsPublic: true },
				channel: readOnly,
				thread: null,
				access,
				collection,
			}).authorized;
		};

		expect(decideAs("write", COLLECTIONS.message)).toBe(false);
		expect(decideAs("read")).toBe(true);
		expect(decideAs("write", COLLECTIONS.reaction)).toBe(true);
	});

	it("lets a member post in a voice channel's chat without voice.connect", () => {
		const listening = channel({
			skey: "3lkvoice",
			voice: true,
			overrides: [{ role: "3lkrole", allow: [], deny: ["voice.connect"] }],
		});

		const chatting = authz({ roles: [role({ permissions: ["voice.chat"] })] });

		expect(decide(SPACE_TYPES.channelVoice, chatting, { channel: listening }).authorized).toBe(
			true,
		);
	});

	it("refuses a member who may read an owner-only channel but not post in it", () => {
		const readable = channel({ ownerOnly: true });

		expect(canRead(authz(), readable)).toBe(true);
		expect(decide(SPACE_TYPES.channelText, authz(), { channel: readable }).authorized).toBe(false);
	});

	it("refuses a member outside a channel's allow list", () => {
		expect(
			decide(SPACE_TYPES.channelText, authz(), {
				channel: channel({ allowedRoles: ["3lkspeaker"] }),
			}).authorized,
		).toBe(false);

		expect(
			decide(SPACE_TYPES.channelText, authz({ roles: [role({ rkey: "3lkspeaker" })] }), {
				channel: channel({ allowedRoles: ["3lkspeaker"] }),
			}).authorized,
		).toBe(true);
	});

	it("refuses a thread whose channel the member may read but not post in", () => {
		const readable = channel({ ownerOnly: true });

		expect(
			decide(SPACE_TYPES.channelThread, authz(), { channel: readable, thread: thread() })
				.authorized,
		).toBe(false);
	});

	it("lets a member post in a thread they may read beside a channel they may post in", () => {
		expect(
			decide(SPACE_TYPES.channelThread, authz(), {
				channel: channel(),
				thread: thread({ visibleToMembers: [ACTOR] }),
			}).authorized,
		).toBe(true);
	});

	it("refuses an access kind it does not recognise", () => {
		expect(
			decideSpaceAccess({
				spaceType: SPACE_TYPES.channelText,
				authz: authz(),
				visibility: { profileIsPublic: true },
				channel: channel(),
				access: "append",
			}).authorized,
		).toBe(false);
	});
});

describe("reaction write decisions", () => {
	const decide = (
		spaceType: string,
		state: ActorAuthz,
		options: Partial<{
			channel: ChannelState | null;
			thread: ThreadState | null;
			collection: string;
		}> = {},
	) => {
		return decideSpaceAccess({
			spaceType,
			authz: state,
			visibility: { profileIsPublic: true },
			channel: options.channel ?? null,
			thread: options.thread ?? null,
			access: "write",
			collection: options.collection ?? COLLECTIONS.reaction,
		});
	};

	const thread = (overrides: Partial<ThreadState> = {}): ThreadState => {
		return {
			space: "at://did:plc:community/space/social.colibri.beta.channel.thread/3lkthread",
			skey: "3lkthread",
			channel: "at://did:plc:community/space/social.colibri.beta.channel.text/3lkchan",
			createdBy: ACTOR,
			visibleToRoles: [],
			visibleToMembers: [],
			closedAt: null,
			locked: false,
			lockedAt: null,
			...overrides,
		};
	};

	const readOnly = channel({
		overrides: [{ role: "3lkmembers", allow: [], deny: ["message.send"] }],
	});

	const reactionsOff = channel({
		overrides: [{ role: "3lkmembers", allow: [], deny: ["message.react"] }],
	});

	const regular = () => {
		return authz({ roles: [role({ rkey: "3lkmembers", isDefault: true })] });
	};

	it("lets a react-only member react but not post", () => {
		expect(decide(SPACE_TYPES.channelText, regular(), { channel: readOnly }).authorized).toBe(true);

		expect(
			decide(SPACE_TYPES.channelText, regular(), {
				channel: readOnly,
				collection: COLLECTIONS.message,
			}).authorized,
		).toBe(false);
	});

	it("lets a send-only member post but not react", () => {
		expect(decide(SPACE_TYPES.channelText, regular(), { channel: reactionsOff }).authorized).toBe(
			false,
		);

		expect(
			decide(SPACE_TYPES.channelText, regular(), {
				channel: reactionsOff,
				collection: COLLECTIONS.message,
			}).authorized,
		).toBe(true);
	});

	it("requires voice.chat to react in a voice channel's chat", () => {
		const voice = channel({
			skey: "3lkvoice",
			voice: true,
			overrides: [{ role: "3lkrole", allow: [], deny: ["voice.connect"] }],
		});

		const chatting = authz({ roles: [role({ permissions: ["voice.chat"] })] });

		expect(decide(SPACE_TYPES.channelVoice, chatting, { channel: voice }).authorized).toBe(true);
		expect(decide(SPACE_TYPES.channelVoice, authz(), { channel: voice }).authorized).toBe(false);

		expect(
			decide(SPACE_TYPES.channelVoice, chatting, {
				channel: voice,
				collection: COLLECTIONS.message,
			}).authorized,
		).toBe(true);
	});

	it("lets a react-only member react in a thread unless it is locked", () => {
		expect(
			decide(SPACE_TYPES.channelThread, regular(), { channel: readOnly, thread: thread() })
				.authorized,
		).toBe(true);

		expect(
			decide(SPACE_TYPES.channelThread, regular(), {
				channel: readOnly,
				thread: thread({ locked: true }),
			}).authorized,
		).toBe(false);

		expect(
			decide(SPACE_TYPES.channelThread, regular(), { channel: reactionsOff, thread: thread() })
				.authorized,
		).toBe(false);
	});
});

describe("thread opener rights", () => {
	const thread = (overrides: Partial<ThreadState> = {}): ThreadState => {
		return {
			space: "at://did:plc:community/space/social.colibri.beta.channel.thread/3lkthread",
			skey: "3lkthread",
			channel: "at://did:plc:community/space/social.colibri.beta.channel.text/3lkchan",
			createdBy: ACTOR,
			visibleToRoles: [],
			visibleToMembers: [],
			closedAt: null,
			locked: false,
			lockedAt: null,
			...overrides,
		};
	};

	const moderator = () => {
		return authz({ actor: OTHER, roles: [role({ permissions: ["thread.manage"] })] });
	};

	it("lets the opener rename, close and delete their thread", () => {
		expect(canRenameThread(authz(), channel(), thread())).toBe(true);
		expect(canCloseThread(authz(), channel(), thread())).toBe(true);
		expect(canDeleteThread(authz(), channel(), thread())).toBe(true);
		expect(canLockThread(authz())).toBe(false);
	});

	it("gives nothing to a member who didn't open the thread", () => {
		const other = authz({ actor: OTHER });

		expect(canRenameThread(other, channel(), thread())).toBe(false);
		expect(canCloseThread(other, channel(), thread())).toBe(false);
		expect(canDeleteThread(other, channel(), thread())).toBe(false);
	});

	it("drops opener rights once the opener leaves, is banned or loses access", () => {
		expect(canDeleteThread(authz({ member: null }), channel(), thread())).toBe(false);
		expect(canDeleteThread(authz({ isBanned: true }), channel(), thread())).toBe(false);

		expect(canDeleteThread(authz(), channel({ visibleToRoles: ["3lkinsiders"] }), thread())).toBe(
			false,
		);
	});

	it("stops the opener closing or reopening a locked thread", () => {
		const locked = thread({ locked: true });

		expect(canCloseThread(authz(), channel(), locked)).toBe(false);
		expect(canRenameThread(authz(), channel(), locked)).toBe(true);
		expect(canDeleteThread(authz(), channel(), locked)).toBe(true);
	});

	it("lets thread managers do everything on any thread", () => {
		const locked = thread({ locked: true });

		expect(canRenameThread(moderator(), channel(), locked)).toBe(true);
		expect(canCloseThread(moderator(), channel(), locked)).toBe(true);
		expect(canDeleteThread(moderator(), channel(), locked)).toBe(true);
		expect(canLockThread(moderator())).toBe(true);
	});
});
