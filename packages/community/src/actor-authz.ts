import { anyOf, type Queryable, type Schema } from "@colibri-social/appview-db";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { ActorAuthz, RoleState } from "./authz.js";

type Batch = {
	actors: Set<string>;
	loaded: Promise<Map<string, ActorAuthz>>;
};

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

export class ActorAuthzReader {
	private readonly batches = new Map<string, Batch>();

	constructor(
		private readonly deps: { db: Queryable; tables: Schema },
		private readonly baseline: (community: string) => Promise<string[]>,
	) {}

	async load(community: string, actor: string): Promise<ActorAuthz> {
		const batch = this.batches.get(community) ?? this.open(community);

		batch.actors.add(actor);

		return (await batch.loaded).get(actor) as ActorAuthz;
	}

	private open(community: string): Batch {
		const actors = new Set<string>();

		const loaded = Promise.resolve().then(() => {
			this.batches.delete(community);

			return this.loadAll(community, [...actors]);
		});

		const batch = { actors, loaded };

		this.batches.set(community, batch);

		return batch;
	}

	private async loadAll(
		community: string,
		actors: readonly string[],
	): Promise<Map<string, ActorAuthz>> {
		const { members } = this.deps.tables;

		const [memberRows, banned, baseline] = await Promise.all([
			this.deps.db
				.select()
				.from(members)
				.where(and(eq(members.community, community), anyOf(members.did, actors))),
			this.bannedAmong(community, actors),
			this.baseline(community),
		]);

		const membersByDid = new Map(memberRows.map((row) => [row.did, row]));
		const roles = await this.rolesByKey(community, new Set(memberRows.flatMap((row) => row.roles)));

		return new Map(
			actors.map((actor) => {
				const isBanned = banned.has(actor);
				const row = membersByDid.get(actor);

				if (!row) {
					return [actor, { actor, community, isOwner: false, isBanned, member: null, roles: [] }];
				}

				const authz: ActorAuthz = {
					actor,
					community,
					isOwner: false,
					isBanned,
					member: {
						did: row.did,
						roles: row.roles,
						joinedAt: row.joinedAt,
						nickname: row.nickname,
					},
					roles: roles.filter((role) => row.roles.includes(role.rkey)),
					baseline,
				};

				return [actor, authz];
			}),
		);
	}

	private async bannedAmong(community: string, actors: readonly string[]): Promise<Set<string>> {
		const { moderationLog } = this.deps.tables;

		const rows = await this.deps.db
			.select({ subject: moderationLog.subject, action: moderationLog.action })
			.from(moderationLog)
			.where(
				and(
					eq(moderationLog.community, community),
					anyOf(moderationLog.subject, actors),
					inArray(moderationLog.action, ["ban", "unban"]),
				),
			)
			.orderBy(desc(moderationLog.rkey));

		const latest = new Map<string | null, string>();

		for (const row of rows) {
			if (!latest.has(row.subject)) latest.set(row.subject, row.action);
		}

		return new Set(actors.filter((actor) => latest.get(actor) === "ban"));
	}

	private async rolesByKey(community: string, rkeys: ReadonlySet<string>): Promise<RoleState[]> {
		if (rkeys.size === 0) return [];

		const { roles } = this.deps.tables;

		const rows = await this.deps.db
			.select()
			.from(roles)
			.where(and(eq(roles.community, community), anyOf(roles.rkey, [...rkeys])))
			.orderBy(desc(roles.position));

		return rows.map(toRole);
	}
}
