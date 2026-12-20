import { isAtUriString } from "@atproto/syntax";
import type { ActivityKind } from "@colibri-social/appview-db";
import {
	asAtUri,
	asDatetime,
	asUriOrUndefined,
	COLLECTIONS,
	social,
	toLexForm,
} from "@colibri-social/lexicons";
import { resolveArtwork } from "./activity-artwork.js";
import { resolveGame } from "./activity-game.js";
import type { AppContext } from "./context.js";
import type { ActivityView } from "./views/activity.js";

const PRESENCE_MAX_WINDOW_MS = 30 * 60 * 1000;
const CLOCK_SLACK_MS = 2 * 60 * 1000;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
const ATRADIO_WINDOW_MS = 6 * 60 * 60 * 1000;
const MAX_TEXT = 256;
const EPOCH_SECONDS_LIMIT = 1e11;

export const text = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;

	const trimmed = value.trim();

	if (trimmed.length === 0) return undefined;

	return trimmed.length > MAX_TEXT ? trimmed.slice(0, MAX_TEXT) : trimmed;
};

export const httpUrl = (value: unknown): string | undefined => {
	const raw = text(value);

	if (!raw) return undefined;

	try {
		const url = new URL(raw);

		return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
	} catch {
		return undefined;
	}
};

const instant = (value: unknown): number | undefined => {
	const raw = text(value);

	if (!raw) return undefined;

	const parsed = Date.parse(raw);

	if (!Number.isNaN(parsed)) return parsed;

	const epoch = Number(raw);

	if (!Number.isFinite(epoch) || epoch <= 0) return undefined;

	return epoch < EPOCH_SECONDS_LIMIT ? epoch * 1000 : epoch;
};

const positiveNumber = (value: unknown): number | null => {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
};

const artistNames = (value: unknown): string[] => {
	if (!Array.isArray(value)) return [];

	return value
		.map((entry) => text((entry as TealArtist | null)?.artistName))
		.filter((name): name is string => name !== undefined);
};

type TealArtist = { artistName?: unknown };

export const TEAL_STATUS_COLLECTION = "fm.teal.actor.status";
export const TEAL_ALPHA_STATUS_COLLECTION = "fm.teal.alpha.actor.status";
export const ROCKSKY_STATUS_COLLECTION = "app.rocksky.actor.status";
export const ATRADIO_STATUS_COLLECTION = "fm.atradio.actor.status";
export const GAMES_STATUS_COLLECTION = "games.atmosphere.status";

type RecordCollectionMethod = "self" | "nsid" | "newest";

const SELF = "self" as RecordCollectionMethod;
const NSID = "nsid" as RecordCollectionMethod;
const NEWEST = "newest" as RecordCollectionMethod;

type Activity = social.colibri.beta.presence.activity.Main;

export type ActivityMapper = {
	collection: string;
	type: RecordCollectionMethod;
	map: (
		record: unknown,
		nowMs: number,
		ctx: AppContext,
	) => Activity | null | Promise<Activity | null>;
};

export const MAPPABLE_ACTIVITIES: readonly ActivityMapper[] = [
	{
		collection: COLLECTIONS.presenceActivity,
		type: NSID,
		map: mapColibriActivity,
	},
	{
		collection: TEAL_STATUS_COLLECTION,
		type: SELF,
		map: mapTealStatus,
	},
	{
		collection: TEAL_ALPHA_STATUS_COLLECTION,
		type: SELF,
		map: mapTealStatus,
	},
	{
		collection: ROCKSKY_STATUS_COLLECTION,
		type: SELF,
		map: mapRockskyStatus,
	},
	{
		collection: ATRADIO_STATUS_COLLECTION,
		type: SELF,
		map: mapAtradioStatus,
	},
	{
		collection: GAMES_STATUS_COLLECTION,
		type: NEWEST,
		map: mapGamesStatus,
	},
];

export function mapColibriActivity(record: unknown, nowMs: number): Activity | null {
	const parsed = social.colibri.beta.presence.activity.$safeParse(toLexForm(record));

	if (!parsed.success) return null;

	const activity = parsed.value;

	// Ensure that activities have valid times
	const expiresAt = Date.parse(activity.expiresAt);

	if (expiresAt <= nowMs) return null;
	if (expiresAt > nowMs + PRESENCE_MAX_WINDOW_MS + CLOCK_SLACK_MS) return null;

	if (activity.service) {
		activity.service.link = httpUrl(activity.service.link) ? activity.service.link : undefined;
	}

	return {
		...activity,
		link: httpUrl(activity.link) ? activity.link : undefined,
	};
}

type TealPlay = {
	trackName?: unknown;
	artists?: unknown;
	releaseName?: unknown;
	releaseMbId?: unknown;
	originUri?: unknown;
	playedTime?: unknown;
	duration?: unknown;
};

type TealStatus = { item?: unknown; time?: unknown; expiry?: unknown };

export async function mapTealStatus(
	record: unknown,
	nowMs: number,
	ctx: AppContext,
): Promise<Activity | null> {
	const status = (record ?? {}) as TealStatus;
	const track = (status.item ?? {}) as TealPlay;
	const title = text(track.trackName);
	const album = text(track.releaseName);
	const artists = artistNames(track.artists);

	const wroteAt = instant(status.time) ?? nowMs;
	const startedAt = instant(track.playedTime) ?? wroteAt;
	const duration = positiveNumber(track.duration); // in seconds

	const endsAt =
		instant(status.expiry) ??
		(duration ? startedAt + duration * 1000 : wroteAt + DEFAULT_WINDOW_MS);

	if (!title) return null;
	if (endsAt <= nowMs) return null;

	const cover = await resolveArtwork(
		{ cache: ctx.artwork, log: ctx.log, video: ctx.videoArtwork },
		{
			track: title,
			artist: artists.join(", ") || undefined,
			release: album,
			releaseMbId: text(track.releaseMbId),
		},
	);

	return {
		$type: COLLECTIONS.presenceActivity,
		title: title,
		summary: [album, artists.join(", ")].filter(Boolean).join(" by "),
		link: asUriOrUndefined(httpUrl(track.originUri)),
		imageUri: asUriOrUndefined(httpUrl(cover)),
		expiresAt: asDatetime(new Date(endsAt).toISOString()),
		details: {
			$type: "social.colibri.beta.presence.activity#listening",
			track: title,
			album: album,
			artists: artists.length > 0 ? artists.slice(0, 16) : undefined,
		},
		progress: {
			startedAt: asDatetime(new Date(startedAt).toISOString()),
			endsAt: duration
				? asDatetime(new Date(startedAt + duration * 1000).toISOString())
				: undefined,
		},
		service: {
			name: "teal.fm",
			link: "https://teal.fm",
		},
	};
}

type RockskyTrack = {
	name?: unknown;
	artist?: unknown;
	album?: unknown;
	albumCoverUrl?: unknown;
	durationMs?: unknown;
};

type RockskyStatus = {
	track?: unknown;
	startedAt?: unknown;
	expiresAt?: unknown;
};

export function mapRockskyStatus(record: unknown, nowMs: number): Activity | null {
	const status = (record ?? {}) as RockskyStatus;
	const track = (status.track ?? {}) as RockskyTrack;
	const title = text(track.name);
	const album = text(track.album);
	const artist = text(track.artist);

	const startedAt = instant(status.startedAt) ?? nowMs;
	const durationMs = positiveNumber(track.durationMs);

	const endsAt =
		instant(status.expiresAt) ??
		(durationMs ? startedAt + durationMs : startedAt + DEFAULT_WINDOW_MS);

	if (!title) return null;
	if (endsAt <= nowMs) return null;

	return {
		$type: COLLECTIONS.presenceActivity,
		title: title,
		summary: [album, artist].filter(Boolean).join(" by "),
		imageUri: asUriOrUndefined(httpUrl(track.albumCoverUrl)),
		expiresAt: asDatetime(new Date(endsAt).toISOString()),
		details: {
			$type: "social.colibri.beta.presence.activity#listening",
			track: title,
			album: album,
			artists: artist ? [artist] : undefined,
		},
		progress: {
			startedAt: asDatetime(new Date(startedAt).toISOString()),
			endsAt: durationMs ? asDatetime(new Date(startedAt + durationMs).toISOString()) : undefined,
		},
		service: {
			name: "Rocksky",
			link: "https://rocksky.app",
		},
	};
}

type AtradioStation = {
	name?: unknown;
	genre?: unknown;
	description?: unknown;
	logo?: unknown;
	homepage?: unknown;
};

type AtradioStatus = { station?: unknown; playedAt?: unknown };

export function mapAtradioStatus(record: unknown, nowMs: number): Activity | null {
	const status = (record ?? {}) as AtradioStatus;
	const station = (status.station ?? {}) as AtradioStation;

	const title = text(station.name);

	if (!title) return null;

	const startedAt = instant(status.playedAt) ?? nowMs;
	const endsAt = startedAt + ATRADIO_WINDOW_MS;

	if (endsAt <= nowMs) return null;

	return {
		$type: COLLECTIONS.presenceActivity,
		title: title,
		summary: text(station.genre) ?? text(station.description) ?? "",
		imageUri: asUriOrUndefined(httpUrl(station.logo)),
		link: asUriOrUndefined(httpUrl(station.homepage)),
		expiresAt: asDatetime(new Date(endsAt).toISOString()),
		details: {
			$type: "social.colibri.beta.presence.activity#listening",
			track: title,
		},
		progress: {
			startedAt: asDatetime(new Date(startedAt).toISOString()),
		},
		service: {
			name: "ATRadio",
			link: "https://atradio.fm/",
		},
	};
}

type GameStatus = {
	game?: unknown;
	state?: unknown;
	details?: { event?: unknown; startedAt?: unknown; endsAt?: unknown } | null;
	embed?: { external?: { uri?: unknown; title?: unknown } | null } | null;
	createdAt?: unknown;
	staleAt?: unknown;
};

export async function mapGamesStatus(
	record: unknown,
	nowMs: number,
	ctx: AppContext,
): Promise<Activity | null> {
	const status = (record ?? {}) as GameStatus;
	const external = status.embed?.external;

	const statusTitle = text(external?.title);
	const game = text(status.game);
	const state = text(status.state);
	const event = text(status.details?.event);

	const createdAt = instant(status.createdAt) ?? nowMs;
	const startedAt = instant(status.details?.startedAt) ?? createdAt;
	const eventEndsAt = instant(status.details?.endsAt);
	const endsAt = instant(status.staleAt) ?? createdAt + DEFAULT_WINDOW_MS;

	if (endsAt <= nowMs) return null;

	const gameUri = game && isAtUriString(game, { strict: false }) ? asAtUri(game) : undefined;

	const found = gameUri
		? await resolveGame({ cache: ctx.games, identity: ctx.identity, log: ctx.log }, gameUri)
		: null;

	const title = found?.title ?? statusTitle;

	if (!title) return null;

	return {
		$type: COLLECTIONS.presenceActivity,
		title: title,
		summary: [state, event].filter(Boolean).join(" - "),
		link: asUriOrUndefined(httpUrl(external?.uri)),
		imageUri: asUriOrUndefined(httpUrl(found?.imageUrl)),
		expiresAt: asDatetime(new Date(endsAt).toISOString()),
		details: {
			$type: "social.colibri.beta.presence.activity#playing",
			game: game && isAtUriString(game, { strict: false }) ? asAtUri(game) : undefined,
			state: state,
			event: event,
		},
		progress: {
			startedAt: asDatetime(new Date(startedAt).toISOString()),
			endsAt: eventEndsAt ? asDatetime(new Date(eventEndsAt).toISOString()) : undefined,
		},
		service: {
			name: "atmosphere.games",
			link: "https://atmosphere.games",
		},
	};
}

export function mapToLegacyActivityRow(
	activity: ActivityView,
): social.colibri.beta.actor.defs.Activity | null {
	const kind = readPresenceActivityType(activity.details?.$type);

	if (kind == null) return null;

	return {
		kind,
		title: activity.title,
		subtitle: activity.summary,
		detail: undefined,
		imageUri: activity.imageUri,
		linkUri: activity.link,
		startedAt: activity.progress?.startedAt,
		endsAt: activity.expiresAt,
		source: activity.service?.name ?? activity.key,
	};
}

function readPresenceActivityType(type: string | undefined): ActivityKind | null {
	switch (type) {
		case social.colibri.beta.presence.activity.playing.$type:
			return "playing";
		case social.colibri.beta.presence.activity.listening.$type:
			return "listening";
		case social.colibri.beta.presence.activity.streaming.$type:
			return "streaming";
		case social.colibri.beta.presence.activity.watching.$type:
			return "watching";
		default:
			return null;
	}
}

const byCollection = new Map(
	MAPPABLE_ACTIVITIES.map((provider) => [provider.collection, provider]),
);

export const getActivityMapper = (collection: string): ActivityMapper | undefined => {
	return byCollection.get(collection);
};
