import type { Schema } from "@colibri-social/appview-db";
import { and, asc, eq, sql } from "drizzle-orm";
import type { ProjectionDeps, RecordRef } from "./context.js";
import type { AdmittedRows } from "./projector.js";

type MessageRow = Schema["messages"]["$inferSelect"];

type ReactionStored = Schema["reactions"]["$inferSelect"];

type MessageStored = Pick<
	MessageRow,
	| "text"
	| "facets"
	| "attachments"
	| "forward"
	| "suppressedEmbeds"
	| "updatedAt"
	| "placement"
	| "rkey"
>;

export type StoredEntry = {
	refusal: string | null;
	message: MessageStored | null;
	reaction: ReactionStored | null;
	recordedPlacement: string | null;
};

const refusalOf = (deps: ProjectionDeps, ref: RecordRef) => {
	const { refusedWrites } = deps.tables;

	return and(
		eq(refusedWrites.space, ref.space.uri),
		eq(refusedWrites.author, ref.author),
		eq(refusedWrites.collection, ref.collection),
		eq(refusedWrites.rkey, ref.rkey),
	);
};

const messageEntry = async (deps: ProjectionDeps, ref: RecordRef): Promise<StoredEntry> => {
	const { messagePlacements, messages, refusedWrites } = deps.tables;

	const recorded = deps.db
		.select({ placement: messagePlacements.placement })
		.from(messagePlacements)
		.where(
			and(
				eq(messagePlacements.space, ref.space.uri),
				eq(messagePlacements.subjectAuthor, ref.author),
				eq(messagePlacements.subjectRkey, ref.rkey),
			),
		)
		.orderBy(asc(messagePlacements.placement))
		.limit(1);

	const [row] = await deps.db
		.select({
			refusal: refusedWrites.reason,
			recordedPlacement: sql<string | null>`(${recorded})`,
			message: {
				rkey: messages.rkey,
				placement: messages.placement,
				text: messages.text,
				facets: messages.facets,
				attachments: messages.attachments,
				forward: messages.forward,
				suppressedEmbeds: messages.suppressedEmbeds,
				updatedAt: messages.updatedAt,
			},
		})
		.from(sql`(select 1) as entry`)
		.leftJoin(
			messages,
			and(
				eq(messages.space, ref.space.uri),
				eq(messages.author, ref.author),
				eq(messages.rkey, ref.rkey),
			),
		)
		.leftJoin(refusedWrites, refusalOf(deps, ref));

	return {
		refusal: row?.refusal ?? null,
		message: row?.message ?? null,
		reaction: null,
		recordedPlacement: row?.recordedPlacement ?? null,
	};
};

const reactionEntry = async (deps: ProjectionDeps, ref: RecordRef): Promise<StoredEntry> => {
	const { reactions, refusedWrites } = deps.tables;

	const [row] = await deps.db
		.select({ refusal: refusedWrites.reason, reaction: reactions })
		.from(sql`(select 1) as entry`)
		.leftJoin(
			reactions,
			and(
				eq(reactions.space, ref.space.uri),
				eq(reactions.author, ref.author),
				eq(reactions.rkey, ref.rkey),
			),
		)
		.leftJoin(refusedWrites, refusalOf(deps, ref));

	return {
		refusal: row?.refusal ?? null,
		message: null,
		reaction: row?.reaction ?? null,
		recordedPlacement: null,
	};
};

export const storedEntry = (
	deps: ProjectionDeps,
	rows: AdmittedRows,
	ref: RecordRef,
): Promise<StoredEntry> => {
	return rows === "messages" ? messageEntry(deps, ref) : reactionEntry(deps, ref);
};
