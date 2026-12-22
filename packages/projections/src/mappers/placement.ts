import { COLLECTIONS, SPACE_TYPES, social } from "@colibri-social/lexicons";
import { isTid } from "@colibri-social/space";
import { and, eq, ne, or } from "drizzle-orm";
import type { ProjectionDeps, RecordRef } from "../context.js";
import { type PlacedMessage, placeMessage, recordedPlacement } from "../placement.js";
import type { Projector } from "../projector.js";

const subjectOf = (deps: ProjectionDeps, ref: RecordRef) => {
	const table = deps.tables.messagePlacements;

	return and(eq(table.space, ref.space.uri), eq(table.placement, ref.rkey));
};

const replace = async (deps: ProjectionDeps, message: PlacedMessage) => {
	const placement = await recordedPlacement(deps, message);

	if (placement) await placeMessage(deps, message, placement);
};

export const placement: Projector<social.colibri.beta.channel.placement.Main> = {
	collection: COLLECTIONS.messagePlacement,
	writer: "authority",
	spaceTypes: [SPACE_TYPES.channelText, SPACE_TYPES.channelVoice, SPACE_TYPES.channelThread],
	schema: social.colibri.beta.channel.placement,
	rkey: (ref) => isTid(ref.rkey),
	put: async (deps, ref, value) => {
		const row = {
			space: ref.space.uri,
			placement: ref.rkey,
			subjectAuthor: value.subject.did,
			subjectRkey: value.subject.rkey,
		};

		const table = deps.tables.messagePlacements;

		await deps.db
			.insert(table)
			.values(row)
			.onConflictDoUpdate({
				target: [table.space, table.placement],
				set: row,
				setWhere: or(
					ne(table.subjectAuthor, row.subjectAuthor),
					ne(table.subjectRkey, row.subjectRkey),
				),
			});

		await replace(deps, { space: row.space, author: row.subjectAuthor, rkey: row.subjectRkey });
	},
	remove: async (deps, ref) => {
		const [row] = await deps.db
			.select()
			.from(deps.tables.messagePlacements)
			.where(subjectOf(deps, ref))
			.limit(1);

		await deps.db.delete(deps.tables.messagePlacements).where(subjectOf(deps, ref));

		if (!row) return;

		await replace(deps, { space: row.space, author: row.subjectAuthor, rkey: row.subjectRkey });
	},
};
