import { and, eq, inArray } from "drizzle-orm";
import type { NotificationDeps } from "./deps.js";
import type { IndexMessageInput } from "./message-types.js";

const FACET_MENTION_TYPE = "social.colibri.beta.richtext.facet#mention";
const FACET_ROLE_TYPE = "social.colibri.beta.richtext.facet#role";
export const MENTION_ROLES_PERMISSION = "mention.roles";

type FacetFeature = { $type?: unknown; did?: unknown; role?: unknown };
type Facet = { features?: FacetFeature[] };

const featuresOf = (raw: unknown): FacetFeature[] => {
	const facet = raw as Facet;

	return Array.isArray(facet?.features) ? facet.features : [];
};

export const extractMentionedDids = (facets: readonly unknown[]): string[] => {
	const out: string[] = [];
	const seen = new Set<string>();

	for (const facet of facets) {
		for (const feature of featuresOf(facet)) {
			if (feature.$type !== FACET_MENTION_TYPE || typeof feature.did !== "string") continue;
			if (seen.has(feature.did)) continue;

			seen.add(feature.did);
			out.push(feature.did);
		}
	}

	return out;
};

export const extractMentionedRoles = (facets: readonly unknown[]): string[] => {
	const out: string[] = [];
	const seen = new Set<string>();

	for (const facet of facets) {
		for (const feature of featuresOf(facet)) {
			if (feature.$type !== FACET_ROLE_TYPE || typeof feature.role !== "string") continue;
			if (seen.has(feature.role)) continue;

			seen.add(feature.role);
			out.push(feature.role);
		}
	}

	return out;
};

const loadMemberPermissions = async (
	deps: NotificationDeps,
	community: string,
	actor: string,
): Promise<Set<string>> => {
	const [memberRow] = await deps.db
		.select({ roles: deps.tables.members.roles })
		.from(deps.tables.members)
		.where(and(eq(deps.tables.members.community, community), eq(deps.tables.members.did, actor)))
		.limit(1);

	if (!memberRow || memberRow.roles.length === 0) return new Set();

	const roleRows = await deps.db
		.select({ permissions: deps.tables.roles.permissions })
		.from(deps.tables.roles)
		.where(
			and(
				eq(deps.tables.roles.community, community),
				inArray(deps.tables.roles.rkey, memberRow.roles),
			),
		);

	const permissions = new Set<string>();

	for (const role of roleRows) {
		for (const permission of role.permissions) permissions.add(permission);
	}

	return permissions;
};

export const expandRoleMentions = async (
	deps: NotificationDeps,
	message: IndexMessageInput,
	roleKeys: readonly string[],
): Promise<Array<{ did: string; roleName: string }>> => {
	const roleRows = await deps.db
		.select()
		.from(deps.tables.roles)
		.where(
			and(
				eq(deps.tables.roles.community, message.community),
				inArray(deps.tables.roles.rkey, roleKeys),
			),
		);

	if (roleRows.length === 0) return [];

	const rolesByKey = new Map(roleRows.map((role) => [role.rkey, role]));

	let authorPermissions: Set<string> | null = null;

	const authorCanMentionAnyRole = async (): Promise<boolean> => {
		if (message.author === message.community) return true;

		authorPermissions ??= await loadMemberPermissions(deps, message.community, message.author);

		return authorPermissions.has(MENTION_ROLES_PERMISSION);
	};

	const authorizedRoles: Array<{ rkey: string; name: string }> = [];

	for (const roleKey of roleKeys) {
		const role = rolesByKey.get(roleKey);

		if (!role || role.isDefault) continue;
		if (!role.mentionable && !(await authorCanMentionAnyRole())) continue;

		authorizedRoles.push({ rkey: role.rkey, name: role.name });
	}

	if (authorizedRoles.length === 0) return [];

	const memberRows = await deps.db
		.select()
		.from(deps.tables.members)
		.where(eq(deps.tables.members.community, message.community));

	const out: Array<{ did: string; roleName: string }> = [];
	const seen = new Set<string>();

	for (const member of memberRows) {
		if (member.did === message.author || seen.has(member.did)) continue;

		const matched = authorizedRoles.find((role) => member.roles.includes(role.rkey));

		if (!matched) continue;

		seen.add(member.did);
		out.push({ did: member.did, roleName: matched.name });
	}

	return out;
};
