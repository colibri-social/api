import type { Schema } from "@colibri-social/appview-db";
import { SPACE_TYPES } from "@colibri-social/lexicons";
import {
	BASELINE_PERMISSIONS,
	type CategoryScope,
	type ChannelState,
	type RoleState,
	type ThreadState,
} from "./authz.js";

export const toRole = (row: Schema["roles"]["$inferSelect"]): RoleState => {
	return {
		rkey: row.rkey,
		name: row.name,
		permissions: row.permissions,
		position: row.position,
		hoisted: row.hoisted,
		mentionable: row.mentionable,
		protected: row.protected,
		isDefault: row.isDefault,
		channelOverrides: row.channelOverrides,
	};
};

export const offeredDefaultsKey = (community: string): string => {
	return `defaultRolePermissions:${community}`;
};

export const parseOffered = (value: string): string[] => {
	try {
		const parsed: unknown = JSON.parse(value);

		return Array.isArray(parsed) ? parsed.filter((key) => typeof key === "string") : [];
	} catch {
		return [];
	}
};

export const toCategoryScope = (
	row: Pick<
		Schema["categories"]["$inferSelect"],
		| "ownerOnly"
		| "allowedRoles"
		| "allowedMembers"
		| "visibleToRoles"
		| "visibleToMembers"
		| "permissionOverrides"
	>,
): CategoryScope => {
	return {
		overrides: row.permissionOverrides ?? null,
		ownerOnly: row.ownerOnly,
		allowedRoles: row.allowedRoles ?? [],
		allowedMembers: row.allowedMembers ?? [],
		visibleToRoles: row.visibleToRoles ?? [],
		visibleToMembers: row.visibleToMembers ?? [],
	};
};

export const toChannelState = (
	row: Schema["channels"]["$inferSelect"],
	category?: CategoryScope | null,
): ChannelState => {
	return {
		space: row.space,
		skey: row.skey,
		voice: row.spaceType === SPACE_TYPES.channelVoice,
		overrides: row.permissionOverrides ?? null,
		ownerOnly: row.ownerOnly,
		allowedRoles: row.allowedRoles,
		allowedMembers: row.allowedMembers,
		visibleToRoles: row.visibleToRoles,
		visibleToMembers: row.visibleToMembers,
		category: category ?? null,
	};
};

export const toThread = (row: Schema["threads"]["$inferSelect"]): ThreadState => {
	return {
		space: row.space,
		skey: row.skey,
		channel: row.channel,
		createdBy: row.createdBy,
		visibleToRoles: row.visibleToRoles,
		visibleToMembers: row.visibleToMembers,
		closedAt: row.closedAt,
		locked: row.locked,
		lockedAt: row.lockedAt,
	};
};

export const baselineWithout = (offered: readonly string[]): string[] => {
	return BASELINE_PERMISSIONS.filter((permission) => !offered.includes(permission));
};
