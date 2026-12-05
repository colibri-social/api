import {
	type ActorAuthz,
	BASELINE_PERMISSIONS,
	type CategoryScope,
	type ChannelState,
} from "../src/authz.js";

export const COMMUNITY = "did:plc:community";

export const channel = (overrides: Partial<ChannelState> = {}): ChannelState => {
	return {
		space: `at://${COMMUNITY}/space/general`,
		skey: "general",
		ownerOnly: false,
		allowedRoles: [],
		allowedMembers: [],
		visibleToRoles: [],
		visibleToMembers: [],
		...overrides,
	};
};

export const category = (overrides: Partial<CategoryScope> = {}): CategoryScope => {
	return {
		ownerOnly: false,
		allowedRoles: [],
		allowedMembers: [],
		visibleToRoles: [],
		visibleToMembers: [],
		...overrides,
	};
};

export const member = (did: string, roles: string[] = []): ActorAuthz => {
	return {
		actor: did,
		community: COMMUNITY,
		isOwner: false,
		isBanned: false,
		member: { did, roles, joinedAt: "2026-10-01T00:00:00.000Z", nickname: null },
		baseline: BASELINE_PERMISSIONS,
		roles: roles.map((rkey) => ({
			rkey,
			name: rkey,
			permissions: [],
			position: 10,
			hoisted: false,
			mentionable: false,
			protected: false,
			isDefault: false,
			channelOverrides: [],
		})),
	};
};
