import { COLLECTIONS, SPACE_TYPES, social } from "@colibri-social/lexicons";
import { and, eq, not, or } from "drizzle-orm";
import type { ProjectionDeps } from "../context.js";
import { communityOf, type Projector } from "../projector.js";

type RequestedImport = { channel: string; requestedAt: string };

const dropUnrequestedImports = async (
	deps: ProjectionDeps,
	community: string,
	registration: string,
	requested: readonly RequestedImport[],
) => {
	const backfills = deps.tables.bridgeBackfills;

	const owned = and(eq(backfills.community, community), eq(backfills.registration, registration));

	const wanted = or(
		...requested.map((entry) =>
			and(eq(backfills.channel, entry.channel), eq(backfills.requestedAt, entry.requestedAt)),
		),
	);

	await deps.db.delete(backfills).where(wanted ? and(owned, not(wanted)) : owned);
};

export const registration: Projector<social.colibri.beta.bridge.registration.Main> = {
	collection: COLLECTIONS.bridgeRegistration,
	writer: "authority",
	spaceTypes: [SPACE_TYPES.communityConfiguration],
	schema: social.colibri.beta.bridge.registration,
	put: async (deps, ref, value) => {
		const community = communityOf(ref.space);

		const row = {
			community,
			id: ref.rkey,
			bridge: value.bridge,
			platform: value.platform,
			remoteSpace: value.remoteSpace,
			remoteSpaceName: value.remoteSpaceName,
			links: value.links.map((link) => ({
				channel: link.channel,
				remoteRoom: link.remoteRoom,
				remoteName: link.remoteName,
				...(link.backfill
					? {
							backfill: {
								...(link.backfill.since ? { since: link.backfill.since } : {}),
								requestedAt: link.backfill.requestedAt,
							},
						}
					: {}),
			})),
			channels: [...(value.channels ?? [])],
			enabled: value.enabled,
			mirrorModeration: value.mirrorModeration ?? false,
			createdBy: value.createdBy,
			createdAt: value.createdAt,
			updatedAt: value.updatedAt ?? null,
		};

		await deps.db
			.insert(deps.tables.bridgeRegistrations)
			.values(row)
			.onConflictDoUpdate({
				target: [deps.tables.bridgeRegistrations.community, deps.tables.bridgeRegistrations.id],
				set: row,
			});

		const requested = value.links.flatMap((link) =>
			link.backfill ? [{ channel: link.channel, requestedAt: link.backfill.requestedAt }] : [],
		);

		await dropUnrequestedImports(deps, community, ref.rkey, requested);
	},
	remove: async (deps, ref) => {
		const community = communityOf(ref.space);
		const registrations = deps.tables.bridgeRegistrations;

		await deps.db
			.delete(registrations)
			.where(and(eq(registrations.community, community), eq(registrations.id, ref.rkey)));

		const rooms = deps.tables.bridgeRemoteRooms;

		await deps.db
			.delete(rooms)
			.where(and(eq(rooms.community, community), eq(rooms.registration, ref.rkey)));

		await dropUnrequestedImports(deps, community, ref.rkey, []);
	},
};
