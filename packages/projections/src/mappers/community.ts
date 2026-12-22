import type { RoleBadge } from "@colibri-social/appview-db";
import {
	blobCid,
	COLLECTIONS,
	communitySpaces,
	normalizePermissionOverrides,
	SELF,
	SPACE_TYPES,
	social,
} from "@colibri-social/lexicons";
import { and, asc, eq, isNull, notInArray, sql } from "drizzle-orm";
import type { ProjectionDeps, RecordRef } from "../context.js";
import { communityOf, type Projector } from "../projector.js";

const isSelf = (ref: RecordRef) => {
	return ref.rkey === SELF;
};

const ICON_BADGE = "social.colibri.beta.role#iconBadge";
const IMAGE_BADGE = "social.colibri.beta.role#imageBadge";
const EMOJI_BADGE = "social.colibri.beta.role#emojiBadge";
const PICTOGRAPHIC = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

const emojiBadgeFromRecord = (badge: object): RoleBadge | null => {
	const value = badge as { emoji?: unknown; customEmoji?: unknown };
	const custom = value.customEmoji as { uri?: unknown; cid?: unknown } | undefined;

	if (custom && typeof custom === "object" && typeof custom.uri === "string") {
		if (!custom.uri.startsWith("at://")) return null;

		return {
			kind: "customEmoji",
			uri: custom.uri,
			...(typeof custom.cid === "string" ? { cid: custom.cid } : {}),
		};
	}

	if (typeof value.emoji === "string" && PICTOGRAPHIC.test(value.emoji)) {
		return { kind: "emoji", emoji: value.emoji };
	}

	return null;
};

const roleBadgeFromRecord = (badge: unknown): RoleBadge | null => {
	if (!badge || typeof badge !== "object") return null;

	const value = badge as { $type?: unknown; icon?: unknown; color?: unknown; image?: unknown };

	if (value.$type === ICON_BADGE && typeof value.icon === "string") {
		return {
			kind: "icon",
			icon: value.icon,
			...(typeof value.color === "string" ? { color: value.color } : {}),
		};
	}

	if (value.$type === IMAGE_BADGE) {
		const cid = blobCid(value.image);

		if (!cid) return null;

		const image = value.image as { mimeType?: unknown; size?: unknown };

		return {
			kind: "image",
			cid,
			mimeType: typeof image.mimeType === "string" ? image.mimeType : "application/octet-stream",
			size: typeof image.size === "number" ? image.size : 0,
		};
	}

	if (value.$type === EMOJI_BADGE) return emojiBadgeFromRecord(badge);

	return null;
};

const ensureCommunityRow = async (deps: ProjectionDeps, community: string) => {
	const spaces = communitySpaces(community);

	await deps.db
		.insert(deps.tables.communities)
		.values({
			did: community,
			name: "",
			profileSpace: spaces.profile,
			configSpace: spaces.configuration,
			membersSpace: spaces.members,
			moderationSpace: spaces.moderation,
			indexedAt: deps.now(),
		})
		.onConflictDoNothing();
};

export const communityProfile: Projector<social.colibri.beta.community.Main> = {
	collection: COLLECTIONS.community,
	writer: "authority",
	spaceTypes: [SPACE_TYPES.communityProfile],
	schema: social.colibri.beta.community,
	rkey: isSelf,
	put: async (deps, ref, value) => {
		const community = communityOf(ref.space);
		const { managingApp, hostRecordApp } = deps.tables.communities;

		await ensureCommunityRow(deps, community);

		await deps.db
			.update(deps.tables.communities)
			.set({
				name: value.name,
				description: value.description ?? null,
				managingApp: value.managingApp,
				hostRecordApp: sql`case when ${eq(managingApp, value.managingApp)} then ${hostRecordApp} end`,
				pictureCid: blobCid(value.picture),
				bannerCid: blobCid(value.banner),
				migratedFrom: value.migratedFrom ?? null,
				indexedAt: deps.now(),
			})
			.where(eq(deps.tables.communities.did, community));
	},
	remove: async (deps, ref) => {
		const community = communityOf(ref.space);

		await deps.db.delete(deps.tables.communities).where(eq(deps.tables.communities.did, community));
	},
};

export const communitySettings: Projector<social.colibri.beta.community.settings.Main> = {
	collection: COLLECTIONS.communitySettings,
	writer: "authority",
	spaceTypes: [SPACE_TYPES.communityConfiguration],
	schema: social.colibri.beta.community.settings,
	rkey: isSelf,
	put: async (deps, ref, value) => {
		const community = communityOf(ref.space);

		await ensureCommunityRow(deps, community);

		await deps.db
			.update(deps.tables.communities)
			.set({
				requiresApproval: value.requiresApprovalToJoin,
				linkEmbeds: value.linkEmbeds ?? true,
				overrideUserNameColors: value.overrideUserNameColors ?? false,
				hideOwnerBadge: value.hideOwnerBadge ?? false,
				customEmoji:
					value.customEmoji === "local" || value.customEmoji === "none" ? value.customEmoji : "all",
				handleChip:
					value.handleChip === "host" || value.handleChip === "none" ? value.handleChip : "owner",
				labelers: value.labelers ?? [],
				indexedAt: deps.now(),
			})
			.where(eq(deps.tables.communities.did, community));

		await Promise.all(
			value.categoryOrder.map((rkey, position) =>
				deps.db
					.update(deps.tables.categories)
					.set({ position })
					.where(
						and(
							eq(deps.tables.categories.community, community),
							eq(deps.tables.categories.rkey, rkey),
						),
					),
			),
		);

		await Promise.all(
			(value.channelOrder ?? []).map((skey, position) =>
				deps.db
					.update(deps.tables.channels)
					.set({ position })
					.where(
						and(
							eq(deps.tables.channels.community, community),
							eq(deps.tables.channels.skey, skey),
							isNull(deps.tables.channels.category),
						),
					),
			),
		);
	},
	remove: async (deps, ref) => {
		const community = communityOf(ref.space);

		await deps.db
			.update(deps.tables.communities)
			.set({
				requiresApproval: false,
				linkEmbeds: true,
				overrideUserNameColors: false,
				hideOwnerBadge: false,
				customEmoji: "all",
				handleChip: "owner",
				labelers: [],
			})
			.where(eq(deps.tables.communities.did, community));
	},
};

export const category: Projector<social.colibri.beta.category.Main> = {
	collection: COLLECTIONS.category,
	writer: "authority",
	spaceTypes: [SPACE_TYPES.communityConfiguration],
	schema: social.colibri.beta.category,
	put: async (deps, ref, value) => {
		const community = communityOf(ref.space);

		const fields = {
			name: value.name,
			channelOrder: [...value.channelOrder],
			ownerOnly: value.ownerOnly ?? false,
			allowedRoles: [...(value.allowedRoles ?? [])],
			allowedMembers: [...(value.allowedMembers ?? [])],
			visibleToRoles: [...(value.visibleToRoles ?? [])],
			visibleToMembers: [...(value.visibleToMembers ?? [])],
			permissionOverrides: value.permissionOverrides
				? normalizePermissionOverrides(value.permissionOverrides)
				: null,
		};

		await deps.db
			.insert(deps.tables.categories)
			.values({ community, rkey: ref.rkey, ...fields })
			.onConflictDoUpdate({
				target: [deps.tables.categories.community, deps.tables.categories.rkey],
				set: fields,
			});

		await Promise.all(
			value.channelOrder.map((skey, position) =>
				deps.db
					.update(deps.tables.channels)
					.set({ category: ref.rkey, position })
					.where(
						and(eq(deps.tables.channels.community, community), eq(deps.tables.channels.skey, skey)),
					),
			),
		);

		const listed = [
			eq(deps.tables.channels.community, community),
			eq(deps.tables.channels.category, ref.rkey),
		];

		if (value.channelOrder.length > 0) {
			listed.push(notInArray(deps.tables.channels.skey, [...value.channelOrder]));
		}

		await deps.db
			.update(deps.tables.channels)
			.set({ category: null })
			.where(and(...listed));
	},
	remove: async (deps, ref) => {
		const community = communityOf(ref.space);

		await deps.db
			.delete(deps.tables.categories)
			.where(
				and(
					eq(deps.tables.categories.community, community),
					eq(deps.tables.categories.rkey, ref.rkey),
				),
			);

		await deps.db
			.update(deps.tables.channels)
			.set({ category: null })
			.where(
				and(
					eq(deps.tables.channels.community, community),
					eq(deps.tables.channels.category, ref.rkey),
				),
			);
	},
};

export const role: Projector<social.colibri.beta.role.Main> = {
	collection: COLLECTIONS.role,
	writer: "authority",
	spaceTypes: [SPACE_TYPES.communityMembers],
	schema: social.colibri.beta.role,
	put: async (deps, ref, value) => {
		const community = communityOf(ref.space);
		const isDefault = value.default ?? false;

		const row = {
			community,
			rkey: ref.rkey,
			name: value.name,
			color: value.color ?? null,
			badge: roleBadgeFromRecord(value.badge),
			permissions: [...value.permissions],
			position: value.position,
			hoisted: !isDefault && (value.hoisted ?? false),
			mentionable: !isDefault && (value.mentionable ?? false),
			protected: value.protected ?? false,
			isDefault,
			channelOverrides: (value.channelOverrides ?? []).map((override) => ({
				channel: override.channel,
				allow: [...(override.allow ?? [])],
				deny: [...(override.deny ?? [])],
			})),
		};

		await deps.db
			.insert(deps.tables.roles)
			.values(row)
			.onConflictDoUpdate({
				target: [deps.tables.roles.community, deps.tables.roles.rkey],
				set: row,
			});
	},
	remove: async (deps, ref) => {
		const community = communityOf(ref.space);

		await deps.db
			.delete(deps.tables.roles)
			.where(and(eq(deps.tables.roles.community, community), eq(deps.tables.roles.rkey, ref.rkey)));
	},
};

export const member: Projector<social.colibri.beta.member.Main> = {
	collection: COLLECTIONS.member,
	writer: "authority",
	spaceTypes: [SPACE_TYPES.communityMembers],
	schema: social.colibri.beta.member,
	rkey: (ref) => ref.rkey.startsWith("did:"),
	put: async (deps, ref, value) => {
		const community = communityOf(ref.space);

		const row = {
			community,
			did: value.subject,
			roles: [...(value.roles ?? [])],
			joinedAt: value.joinedAt,
			nickname: value.nickname ?? null,
		};

		await deps.db
			.insert(deps.tables.members)
			.values(row)
			.onConflictDoUpdate({
				target: [deps.tables.members.community, deps.tables.members.did],
				set: row,
			});
	},
	remove: async (deps, ref) => {
		const community = communityOf(ref.space);

		await deps.db
			.delete(deps.tables.members)
			.where(
				and(eq(deps.tables.members.community, community), eq(deps.tables.members.did, ref.rkey)),
			);
	},
};

const listingCategory = async (
	deps: ProjectionDeps,
	community: string,
	space: string,
	skey: string,
): Promise<{ category: string; position: number } | null> => {
	const [existing] = await deps.db
		.select({ category: deps.tables.channels.category })
		.from(deps.tables.channels)
		.where(eq(deps.tables.channels.space, space))
		.limit(1);

	if (existing?.category) return null;

	const categories = await deps.db
		.select({
			rkey: deps.tables.categories.rkey,
			channelOrder: deps.tables.categories.channelOrder,
		})
		.from(deps.tables.categories)
		.where(eq(deps.tables.categories.community, community))
		.orderBy(asc(deps.tables.categories.position), asc(deps.tables.categories.rkey));

	for (const category of categories) {
		const position = category.channelOrder.indexOf(skey);

		if (position >= 0) return { category: category.rkey, position };
	}

	return null;
};

const loosePosition = async (
	deps: ProjectionDeps,
	community: string,
	space: string,
	skey: string,
): Promise<{ position: number } | null> => {
	const [existing] = await deps.db
		.select({ category: deps.tables.channels.category })
		.from(deps.tables.channels)
		.where(eq(deps.tables.channels.space, space))
		.limit(1);

	if (existing?.category) return null;

	const { records } = deps.tables;

	const [settings] = await deps.db
		.select({ value: records.value })
		.from(records)
		.where(
			and(
				eq(records.space, communitySpaces(community).configuration),
				eq(records.author, community),
				eq(records.collection, COLLECTIONS.communitySettings),
				eq(records.rkey, SELF),
			),
		)
		.limit(1);

	const order = (settings?.value as { channelOrder?: unknown } | undefined)?.channelOrder;
	const position = Array.isArray(order) ? order.indexOf(skey) : -1;

	return position >= 0 ? { position } : null;
};

export const channel: Projector<social.colibri.beta.channel.Main> = {
	collection: COLLECTIONS.channel,
	writer: "authority",
	spaceTypes: [SPACE_TYPES.channelText, SPACE_TYPES.channelVoice],
	schema: social.colibri.beta.channel,
	rkey: isSelf,
	put: async (deps, ref, value) => {
		const community = communityOf(ref.space);

		const row = {
			space: ref.space.uri,
			community,
			spaceType: ref.space.spaceType,
			skey: ref.space.skey,
			name: value.name,
			description: value.description ?? null,
			ownerOnly: value.ownerOnly ?? false,
			allowedRoles: [...(value.allowedRoles ?? [])],
			allowedMembers: [...(value.allowedMembers ?? [])],
			visibleToRoles: [...(value.visibleToRoles ?? [])],
			visibleToMembers: [...(value.visibleToMembers ?? [])],
			linkEmbeds: value.linkEmbeds ?? null,
			migratedFrom: value.migratedFrom ?? null,
			permissionOverrides: value.permissionOverrides
				? normalizePermissionOverrides(value.permissionOverrides)
				: null,
		};

		const placement =
			(await listingCategory(deps, community, ref.space.uri, ref.space.skey)) ??
			(await loosePosition(deps, community, ref.space.uri, ref.space.skey));

		const placed = placement ? { ...row, ...placement } : row;

		await deps.db
			.insert(deps.tables.channels)
			.values(placed)
			.onConflictDoUpdate({ target: deps.tables.channels.space, set: placed });
	},
	remove: async (deps, ref) => {
		await deps.db.delete(deps.tables.channels).where(eq(deps.tables.channels.space, ref.space.uri));
	},
};

export const moderation: Projector<social.colibri.beta.moderation.Main> = {
	collection: COLLECTIONS.moderation,
	writer: "authority",
	spaceTypes: [SPACE_TYPES.communityModeration],
	schema: social.colibri.beta.moderation,
	put: async (deps, ref, value) => {
		const community = communityOf(ref.space);

		const row = {
			community,
			rkey: ref.rkey,
			action: value.action as "ban" | "unban" | "kick",
			subject: value.subject,
			reason: value.reason ?? null,
			createdBy: value.createdBy,
			createdAt: value.createdAt,
		};

		await deps.db
			.insert(deps.tables.moderationLog)
			.values(row)
			.onConflictDoUpdate({
				target: [deps.tables.moderationLog.community, deps.tables.moderationLog.rkey],
				set: row,
			});
	},
	remove: async (deps, ref) => {
		const community = communityOf(ref.space);

		await deps.db
			.delete(deps.tables.moderationLog)
			.where(
				and(
					eq(deps.tables.moderationLog.community, community),
					eq(deps.tables.moderationLog.rkey, ref.rkey),
				),
			);
	},
};
