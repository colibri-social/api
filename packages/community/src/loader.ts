import type { Queryable, Schema } from "@colibri-social/appview-db";
import { SPACE_TYPES } from "@colibri-social/lexicons";
import { tryParseSpaceRef } from "@colibri-social/space";
import { and, count, desc, eq, inArray } from "drizzle-orm";
import {
	type ActorAuthz,
	BASELINE_PERMISSIONS,
	type CategoryScope,
	type ChannelState,
	type RoleState,
	type ThreadState,
} from "./authz.js";
import { LoaderCache, type LoaderCacheOptions } from "./loader-cache.js";

export type CommunityRow = Awaited<ReturnType<CommunityLoader["community"]>>;

export type LoaderDeps = {
	db: Queryable;
	tables: Schema;
	cache?: LoaderCacheOptions;
};

const toRole = (row: Schema["roles"]["$inferSelect"]): RoleState => {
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

const parseOffered = (value: string): string[] => {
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

const toThread = (row: Schema["threads"]["$inferSelect"]): ThreadState => {
	return {
		space: row.space,
		skey: row.skey,
		channel: row.channel,
		createdBy: row.createdBy,
		visibleToRoles: row.visibleToRoles,
		visibleToMembers: row.visibleToMembers,
		closedAt: row.closedAt,
		locked: row.locked,
	};
};

const communityOfSpace = (space: string): string | null => {
	return tryParseSpaceRef(space)?.authority ?? null;
};

export class CommunityLoader {
	private readonly cache: LoaderCache | null;

	constructor(private readonly deps: LoaderDeps) {
		this.cache = deps.cache ? new LoaderCache(deps.cache) : null;
	}

	invalidate(community: string): void {
		this.cache?.invalidate(community);
	}

	private cached<T>(community: string | null, key: string, load: () => Promise<T>): Promise<T> {
		if (!this.cache || !community) return load();

		return this.cache.get(community, key, load);
	}

	community(did: string) {
		return this.cached(did, "community", async () => {
			const [row] = await this.deps.db
				.select()
				.from(this.deps.tables.communities)
				.where(eq(this.deps.tables.communities.did, did))
				.limit(1);

			return row ?? null;
		});
	}

	channel(space: string): Promise<ChannelState | null> {
		return this.cached(communityOfSpace(space), `channel ${space}`, async () => {
			const [row] = await this.deps.db
				.select()
				.from(this.deps.tables.channels)
				.where(eq(this.deps.tables.channels.space, space))
				.limit(1);

			if (!row) return null;

			return toChannelState(row, await this.categoryScope(row.community, row.category));
		});
	}

	async categoryScope(community: string, category: string | null): Promise<CategoryScope | null> {
		if (!category) return null;

		return this.cached(community, `category ${category}`, () => {
			return this.loadCategoryScope(community, category);
		});
	}

	private async loadCategoryScope(
		community: string,
		category: string,
	): Promise<CategoryScope | null> {
		const [row] = await this.deps.db
			.select()
			.from(this.deps.tables.categories)
			.where(
				and(
					eq(this.deps.tables.categories.community, community),
					eq(this.deps.tables.categories.rkey, category),
				),
			)
			.limit(1);

		return row ? toCategoryScope(row) : null;
	}

	categoryScopes(community: string): Promise<Map<string, CategoryScope>> {
		return this.cached(community, "categories", async () => {
			const rows = await this.deps.db
				.select()
				.from(this.deps.tables.categories)
				.where(eq(this.deps.tables.categories.community, community));

			return new Map(rows.map((row) => [row.rkey, toCategoryScope(row)]));
		});
	}

	async threadRow(space: string) {
		const [row] = await this.deps.db
			.select()
			.from(this.deps.tables.threads)
			.where(eq(this.deps.tables.threads.space, space))
			.limit(1);

		return row ?? null;
	}

	async threadAnchoredAt(space: string, did: string, rkey: string) {
		const threads = this.deps.tables.threads;

		const [row] = await this.deps.db
			.select()
			.from(threads)
			.where(
				and(
					eq(threads.anchorSpace, space),
					eq(threads.anchorAuthor, did),
					eq(threads.anchorRkey, rkey),
				),
			)
			.limit(1);

		return row ?? null;
	}

	thread(space: string): Promise<ThreadState | null> {
		return this.cached(communityOfSpace(space), `thread ${space}`, async () => {
			const row = await this.threadRow(space);

			return row ? toThread(row) : null;
		});
	}

	async spaceStates(
		space: string,
		spaceType: string,
	): Promise<{ channel: ChannelState | null; thread: ThreadState | null }> {
		if (spaceType !== SPACE_TYPES.channelThread) {
			return { channel: await this.channel(space), thread: null };
		}

		const thread = await this.thread(space);

		if (!thread) return { channel: null, thread: null };

		return { channel: await this.channel(thread.channel), thread };
	}

	memberCount(community: string): Promise<number> {
		return this.cached(community, "memberCount", async () => {
			const [row] = await this.deps.db
				.select({ value: count() })
				.from(this.deps.tables.members)
				.where(eq(this.deps.tables.members.community, community));

			return row?.value ?? 0;
		});
	}

	roles(community: string): Promise<RoleState[]> {
		return this.cached(community, "roles", async () => {
			const rows = await this.deps.db
				.select()
				.from(this.deps.tables.roles)
				.where(eq(this.deps.tables.roles.community, community))
				.orderBy(desc(this.deps.tables.roles.position));

			return rows.map(toRole);
		});
	}

	offeredDefaults(community: string): Promise<string[] | null> {
		return this.cached(community, "offeredDefaults", async () => {
			const [row] = await this.deps.db
				.select({ value: this.deps.tables.serviceState.value })
				.from(this.deps.tables.serviceState)
				.where(eq(this.deps.tables.serviceState.key, offeredDefaultsKey(community)))
				.limit(1);

			return row ? parseOffered(row.value) : null;
		});
	}

	async baseline(community: string): Promise<string[]> {
		const offered = (await this.offeredDefaults(community)) ?? [];

		return BASELINE_PERMISSIONS.filter((permission) => !offered.includes(permission));
	}

	isBanned(community: string, actor: string): Promise<boolean> {
		return this.cached(community, `banned ${actor}`, () => this.loadBanned(community, actor));
	}

	private async loadBanned(community: string, actor: string): Promise<boolean> {
		const [latest] = await this.deps.db
			.select({ action: this.deps.tables.moderationLog.action })
			.from(this.deps.tables.moderationLog)
			.where(
				and(
					eq(this.deps.tables.moderationLog.community, community),
					eq(this.deps.tables.moderationLog.subject, actor),
					inArray(this.deps.tables.moderationLog.action, ["ban", "unban"]),
				),
			)
			.orderBy(desc(this.deps.tables.moderationLog.rkey))
			.limit(1);

		return latest?.action === "ban";
	}

	async authz(community: string, actor: string): Promise<ActorAuthz> {
		if (actor === community) {
			return { actor, community, isOwner: true, isBanned: false, member: null, roles: [] };
		}

		return this.cached(community, `authz ${actor}`, () => this.loadAuthz(community, actor));
	}

	private async loadAuthz(community: string, actor: string): Promise<ActorAuthz> {
		const [[memberRow], banned, baseline] = await Promise.all([
			this.deps.db
				.select()
				.from(this.deps.tables.members)
				.where(
					and(
						eq(this.deps.tables.members.community, community),
						eq(this.deps.tables.members.did, actor),
					),
				)
				.limit(1),
			this.isBanned(community, actor),
			this.baseline(community),
		]);

		if (!memberRow) {
			return { actor, community, isOwner: false, isBanned: banned, member: null, roles: [] };
		}

		const held = memberRow.roles;
		const roles = held.length === 0 ? [] : await this.rolesByKey(community, held);

		return {
			actor,
			community,
			isOwner: false,
			isBanned: banned,
			member: {
				did: memberRow.did,
				roles: held,
				joinedAt: memberRow.joinedAt,
				nickname: memberRow.nickname,
			},
			roles,
			baseline,
		};
	}

	private async rolesByKey(community: string, rkeys: string[]): Promise<RoleState[]> {
		const rows = await this.deps.db
			.select()
			.from(this.deps.tables.roles)
			.where(
				and(
					eq(this.deps.tables.roles.community, community),
					inArray(this.deps.tables.roles.rkey, rkeys),
				),
			)
			.orderBy(desc(this.deps.tables.roles.position));

		return rows.map(toRole);
	}
}
