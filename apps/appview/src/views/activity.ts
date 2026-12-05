import type { ListeningSource } from "@colibri-social/appview-db";
import { asDatetime, asUri, type social } from "@colibri-social/lexicons";
import { and, eq, inArray } from "drizzle-orm";
import { LISTENING_SOURCES } from "../activity-providers.js";
import type { AppContext } from "../context.js";
import { embedMediaUrl } from "../embed-token.js";

export type ActivityView = social.colibri.beta.actor.defs.Activity;

export type ActivityRow = {
	kind: string;
	title: string;
	subtitle: string | null;
	detail: string | null;
	imageUrl: string | null;
	linkUri: string | null;
	startedAt: string | null;
	endsAt: string | null;
	source: string;
};

export const activityIsCurrent = (row: Pick<ActivityRow, "endsAt">, nowMs: number): boolean => {
	if (!row.endsAt) return true;

	const endsAt = Date.parse(row.endsAt);

	return Number.isNaN(endsAt) || endsAt > nowMs;
};

const uriOrUndefined = (value: string | null): ActivityView["linkUri"] => {
	if (!value) return undefined;

	try {
		return asUri(value);
	} catch {
		return undefined;
	}
};

const datetimeOrUndefined = (value: string | null): ActivityView["startedAt"] => {
	if (!value) return undefined;

	try {
		return asDatetime(value);
	} catch {
		return undefined;
	}
};

const proxiedImage = (ctx: AppContext, imageUrl: string | null): string | undefined => {
	return imageUrl
		? embedMediaUrl(
				{
					publicUrl: ctx.config.PUBLIC_URL,
					signingKey: ctx.config.SIGNING_KEY,
					nowSeconds: Math.floor(Date.now() / 1000),
				},
				"image",
				imageUrl,
			)
		: undefined;
};

const activityView = (ctx: AppContext, row: ActivityRow): ActivityView => {
	return {
		kind: row.kind as ActivityView["kind"],
		title: row.title,
		subtitle: row.subtitle ?? undefined,
		detail: row.detail ?? undefined,
		imageUri: uriOrUndefined(proxiedImage(ctx, row.imageUrl) ?? null),
		linkUri: uriOrUndefined(row.linkUri),
		startedAt: datetimeOrUndefined(row.startedAt),
		endsAt: datetimeOrUndefined(row.endsAt),
		source: row.source,
	};
};

const startedFirst = (left: ActivityRow, right: ActivityRow): number => {
	const started = Date.parse(right.startedAt ?? "") - Date.parse(left.startedAt ?? "");

	if (!Number.isNaN(started) && started !== 0) return started;
	if (left.startedAt && !right.startedAt) return -1;
	if (!left.startedAt && right.startedAt) return 1;

	return left.source.localeCompare(right.source);
};

export const pickListening = <Row extends Pick<ActivityRow, "source">>(
	newestFirst: readonly Row[],
	listeningSource: ListeningSource,
): Row[] => {
	if (listeningSource === "all") return [...newestFirst];

	const listening = newestFirst.filter((row) => LISTENING_SOURCES.has(row.source));

	const shown = listening.find((row) => row.source === listeningSource) ?? listening[0];

	return newestFirst.filter((row) => !LISTENING_SOURCES.has(row.source) || row === shown);
};

export const loadActivities = async (
	ctx: AppContext,
	dids: readonly string[],
): Promise<Map<string, ActivityView[]>> => {
	const out = new Map<string, ActivityView[]>();

	if (dids.length === 0) return out;

	const { db, tables } = ctx.database;

	const rows = await db
		.select({
			activity: tables.actorActivity,
			listeningSource: tables.actorSettings.listeningSource,
		})
		.from(tables.actorActivity)
		.innerJoin(tables.actorSettings, eq(tables.actorSettings.did, tables.actorActivity.did))
		.where(
			and(
				inArray(tables.actorActivity.did, [...dids]),
				eq(tables.actorSettings.shareActivity, true),
			),
		);

	const now = Date.now();
	const current = new Map<string, ActivityRow[]>();
	const preferred = new Map<string, ListeningSource>();

	for (const { activity, listeningSource } of rows) {
		preferred.set(activity.did, listeningSource);

		if (!activityIsCurrent(activity, now)) continue;

		const forDid = current.get(activity.did) ?? [];

		forDid.push(activity);
		current.set(activity.did, forDid);
	}

	for (const [did, forDid] of current) {
		const shown = pickListening(forDid.sort(startedFirst), preferred.get(did) ?? "all");

		out.set(
			did,
			shown.map((row) => activityView(ctx, row)),
		);
	}

	return out;
};

export const loadActorActivities = async (
	ctx: AppContext,
	did: string,
): Promise<ActivityView[]> => {
	return (await loadActivities(ctx, [did])).get(did) ?? [];
};
