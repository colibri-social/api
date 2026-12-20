import type { actorActivities, ListeningSource } from "@colibri-social/appview-db";
import { asNsid, asUriOrUndefined, COLLECTIONS, social } from "@colibri-social/lexicons";
import { and, eq, gt, inArray } from "drizzle-orm";
import {
	ATRADIO_STATUS_COLLECTION,
	ROCKSKY_STATUS_COLLECTION,
	TEAL_ALPHA_STATUS_COLLECTION,
	TEAL_STATUS_COLLECTION,
} from "../activity-mapper.js";
import type { AppContext } from "../context.js";
import { embedMediaUrl } from "../embed-token.js";

export type ActivityView = social.colibri.beta.presence.defs.ActivityView;
type ActivityRow = typeof actorActivities.$inferSelect;

const SOURCE_KEYS: Record<string, readonly string[]> = {
	"teal.fm": [TEAL_STATUS_COLLECTION, TEAL_ALPHA_STATUS_COLLECTION],
	"rocksky.app": [ROCKSKY_STATUS_COLLECTION],
	"atradio.fm": [ATRADIO_STATUS_COLLECTION],
};

const pickListening = (
	newestFirst: ActivityView[],
	preferred: string | undefined,
): ActivityView[] => {
	if (!preferred || preferred === "all") return newestFirst;

	const { listening } = social.colibri.beta.presence.activity;
	const songs = newestFirst.filter((view) => view.details?.$type === listening.$type);
	const shown = songs.find((view) => SOURCE_KEYS[preferred]?.includes(view.key)) ?? songs[0];

	return newestFirst.filter((view) => !songs.includes(view) || view === shown);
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
	const activity = row.activity as social.colibri.beta.presence.activity.Main;

	return {
		key: asNsid(row.collection === COLLECTIONS.presenceActivity ? row.key : row.collection),
		title: activity.title,
		summary: activity.summary,
		link: activity.link,
		imageUri: asUriOrUndefined(proxiedImage(ctx, activity.imageUri ?? null)),
		details: activity.details,
		hasParty: row.partySessionId !== null,
		progress: activity.progress,
		service: activity.service && {
			name: activity.service.name,
			link: activity.service.link,
			iconUri: asUriOrUndefined(proxiedImage(ctx, activity.service.iconUri ?? null)),
		},
		expiresAt: activity.expiresAt,
	};
};

export const loadActivityViews = async (
	ctx: AppContext,
	dids: readonly string[],
): Promise<Map<string, ActivityView[]>> => {
	const { db, tables } = ctx.database;
	const out = new Map<string, ActivityView[]>();
	const preferred = new Map<string, ListeningSource>();

	if (dids.length === 0) {
		return out;
	}

	const rows = await db
		.select({
			activity: tables.actorActivities,
			listeningSource: tables.actorSettings.listeningSource,
		})
		.from(tables.actorActivities)
		.innerJoin(tables.actorSettings, eq(tables.actorSettings.did, tables.actorActivities.did))
		.where(
			and(
				inArray(tables.actorActivities.did, [...dids]),
				eq(tables.actorSettings.shareActivity, true),
				gt(tables.actorActivities.expiresAt, new Date().toISOString()),
			),
		);

	for (const { activity, listeningSource } of rows) {
		preferred.set(activity.did, listeningSource);

		const entries = out.get(activity.did) ?? [];
		const view = activityView(ctx, activity);
		const existing = entries.findIndex((entry) => entry.key === view.key);

		if (existing === -1) entries.push(view);
		else if (activity.collection === COLLECTIONS.presenceActivity) entries[existing] = view;

		out.set(activity.did, entries);
	}

	for (let [did, entries] of out) {
		entries.sort((a, b) => {
			const dateA = a.progress?.startedAt ? new Date(a.progress.startedAt).getTime() : 0;
			const dateB = b.progress?.startedAt ? new Date(b.progress.startedAt).getTime() : 0;

			return dateB - dateA;
		});

		entries = pickListening(entries, preferred.get(did));
		out.set(did, entries);
	}

	return out;
};

export const loadActorActivities = async (
	ctx: AppContext,
	did: string,
): Promise<ActivityView[]> => {
	return (await loadActivityViews(ctx, [did])).get(did) ?? [];
};
