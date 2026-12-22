import type { Queryable, Schema } from "@colibri-social/appview-db";
import { tidPlus, tidTime, tidWithTimeOf } from "@colibri-social/space";
import { and, asc, eq, lte, ne } from "drizzle-orm";

export type PlacementDeps = { db: Queryable; tables: Schema };

export type PlacedMessage = { space: string; author: string; rkey: string };

export type MovedPlacement = {
	source: string;
	author: string;
	rkey: string;
	batch: string;
	placement: string;
};

const RECEIVED_WINDOW_MS = 15 * 60 * 1000;

export const receivedPlacement = (rkey: string, rev: string | undefined): string => {
	const keyTime = tidTime(rkey);
	const revTime = rev ? tidTime(rev) : null;

	if (!rev || keyTime === null || revTime === null) return rkey;
	if (Math.abs(revTime - keyTime) > RECEIVED_WINDOW_MS) return rkey;

	return tidWithTimeOf(rev, rkey);
};

export const placedBelow = (placement: string, parent: string | undefined): string => {
	return parent !== undefined && parent >= placement ? tidPlus(parent, 1) : placement;
};

export const recordedPlacement = async (
	deps: PlacementDeps,
	message: PlacedMessage,
): Promise<string | undefined> => {
	const table = deps.tables.messagePlacements;

	const [row] = await deps.db
		.select({ placement: table.placement })
		.from(table)
		.where(
			and(
				eq(table.space, message.space),
				eq(table.subjectAuthor, message.author),
				eq(table.subjectRkey, message.rkey),
			),
		)
		.orderBy(asc(table.placement))
		.limit(1);

	return row?.placement;
};

export const storedPlacement = async (
	deps: PlacementDeps,
	message: PlacedMessage,
): Promise<string | undefined> => {
	const table = deps.tables.messages;

	const [row] = await deps.db
		.select({ placement: table.placement })
		.from(table)
		.where(
			and(
				eq(table.space, message.space),
				eq(table.author, message.author),
				eq(table.rkey, message.rkey),
			),
		)
		.limit(1);

	return row?.placement;
};

export const settleReplies = async (
	deps: PlacementDeps,
	parent: PlacedMessage & { placement: string },
): Promise<void> => {
	const table = deps.tables.messages;
	const queue = [parent];

	for (let next = queue.shift(); next; next = queue.shift()) {
		const replies = await deps.db
			.select({ author: table.author, rkey: table.rkey })
			.from(table)
			.where(
				and(
					eq(table.space, next.space),
					eq(table.parentAuthor, next.author),
					eq(table.parentRkey, next.rkey),
					lte(table.placement, next.placement),
				),
			);

		for (const reply of replies) {
			const message = { space: next.space, author: reply.author, rkey: reply.rkey };

			if (await recordedPlacement(deps, message)) continue;

			const placement = tidPlus(next.placement, 1);

			await deps.db
				.update(table)
				.set({ placement })
				.where(
					and(
						eq(table.space, message.space),
						eq(table.author, message.author),
						eq(table.rkey, message.rkey),
					),
				);

			queue.push({ ...message, placement });
		}
	}
};

export const placeMessage = async (
	deps: PlacementDeps,
	message: PlacedMessage,
	placement: string,
): Promise<void> => {
	const table = deps.tables.messages;

	await deps.db
		.update(table)
		.set({ placement })
		.where(
			and(
				eq(table.space, message.space),
				eq(table.author, message.author),
				eq(table.rkey, message.rkey),
				ne(table.placement, placement),
			),
		);

	await settleReplies(deps, { ...message, placement });
};

export const movedPlacementKey = (space: string, author: string, rkey: string): string => {
	return `${space} ${author} ${rkey}`;
};

export const movedPlacements = (moved: readonly MovedPlacement[]): Map<string, string> => {
	const byBatch = new Map<string, MovedPlacement[]>();

	for (const entry of moved) byBatch.set(entry.batch, [...(byBatch.get(entry.batch) ?? []), entry]);

	const placed = new Map<string, string>();

	for (const [batch, entries] of byBatch) {
		const ordered = [...entries].sort((a, b) =>
			a.placement < b.placement ? -1 : a.placement > b.placement ? 1 : 0,
		);

		for (const [index, entry] of ordered.entries()) {
			placed.set(movedPlacementKey(entry.source, entry.author, entry.rkey), tidPlus(batch, index));
		}
	}

	return placed;
};
