import {
	hiddenFrom,
	messageLabels,
	messageLabelsMany,
	messageRefKey,
	movedOutOf,
} from "@colibri-social/projections";
import { and, desc, eq, lt, ne } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import { labelReads } from "../label-reads.js";
import { groupBySpace, movedIn, placementRefKey } from "./channel-moves.js";

type PlacedMessage = {
	author: string;
	placement: string;
};

type Arrival = PlacedMessage & { hidden: boolean };

export type MovedAround = {
	gone: ReadonlySet<string>;
	arrivals: readonly Arrival[];
};

export type NewestVisible = {
	message: PlacedMessage | undefined;
	withheldFrom: ReadonlySet<string>;
};

const SCAN_SIZES = [5, ...Array.from({ length: 10 }, () => 100)];

export const loadMovedAround = async (
	ctx: BaseContext,
	space: string,
	sources: readonly string[],
): Promise<MovedAround> => {
	const [gone, arrived] = await Promise.all([
		movedOutOf(labelReads(ctx), space, sources),
		movedIn(labelReads(ctx), space, sources),
	]);

	const groups = [...groupBySpace(arrived.rows)].map(([source, subjects]) => ({
		space: source,
		subjects,
	}));

	const labels = await messageLabelsMany(ctx.database, groups, sources);
	const hidden = new Map([...labels].map(([source, held]) => [source, hiddenFrom(held)]));

	const arrivals = arrived.rows.map((row) => ({
		author: row.author,
		placement: arrived.placements.get(placementRefKey(row)) ?? row.placement,
		hidden: hidden.get(row.space)?.has(messageRefKey(row.author, row.rkey)) ?? false,
	}));

	return { gone, arrivals };
};

const newerOf = (
	a: PlacedMessage | undefined,
	b: PlacedMessage | undefined,
): PlacedMessage | undefined => {
	if (!a || !b) return a ?? b;

	return b.placement > a.placement ? b : a;
};

export const newestVisible = async (
	ctx: BaseContext,
	space: string,
	sources: readonly string[],
	{ gone, arrivals }: MovedAround,
	except?: string,
): Promise<NewestVisible> => {
	const table = ctx.database.tables.messages;
	const arrived = arrivals.filter((message) => message.author !== except);
	const withheld: PlacedMessage[] = arrived.filter((message) => message.hidden);

	let newest = arrived
		.filter((message) => !message.hidden)
		.reduce<PlacedMessage | undefined>(newerOf, undefined);

	let before: string | undefined;

	for (const size of SCAN_SIZES) {
		const rows = await ctx.database.db
			.select({ author: table.author, rkey: table.rkey, placement: table.placement })
			.from(table)
			.where(
				and(
					eq(table.space, space),
					except === undefined ? undefined : ne(table.author, except),
					before === undefined ? undefined : lt(table.placement, before),
				),
			)
			.orderBy(desc(table.placement))
			.limit(size);

		const staying = rows.filter((row) => !gone.has(messageRefKey(row.author, row.rkey)));
		const hidden = hiddenFrom(await messageLabels(ctx.database, space, sources, staying));

		const isHidden = (row: (typeof rows)[number]) => {
			return hidden.has(messageRefKey(row.author, row.rkey));
		};

		const native = staying.find((row) => !isHidden(row));

		withheld.push(...staying.filter(isHidden));
		before = rows.at(-1)?.placement;

		const reachedArrival = newest && before !== undefined && newest.placement > before;

		newest = newerOf(newest, native);

		if (native || reachedArrival || rows.length < size) break;
	}

	const end = newest?.placement ?? "";

	return {
		message: newest,
		withheldFrom: new Set(
			withheld.filter((message) => message.placement > end).map((message) => message.author),
		),
	};
};
