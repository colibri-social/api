import type { BridgedAttribution } from "@colibri-social/appview-db";
import type { Variant } from "@colibri-social/blobs";
import { mapWithConcurrency } from "@colibri-social/identity";
import {
	asDid,
	asHandle,
	asTid,
	asUriOrUndefined,
	blobCid,
	COLLECTIONS,
	type social,
} from "@colibri-social/lexicons";
import type { NotificationAuthors } from "@colibri-social/notifications";
import { PdsClient, tryParseSpaceRef, XrpcError } from "@colibri-social/space";
import { inArray } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { signBlobUrl } from "../media-token.js";
import { presenceOf } from "../presence.js";
import { loadActivities } from "./activity.js";
import { loadVoiceStates } from "./voice-state.js";

export type ProfileView = social.colibri.beta.actor.defs.ProfileView;

type PresenceRow = Parameters<typeof presenceOf>[0];

type VoiceState = social.colibri.beta.actor.defs.VoiceState;

type ColibriProfile = social.colibri.beta.actor.profile.Main;

type BlueskyProfile = {
	displayName?: string;
	description?: string;
	pronouns?: string;
	avatar?: unknown;
	banner?: unknown;
};

const CACHE_TTL_MS = 15 * 60 * 1000;

const inSpace = (voice: VoiceState, space: string | undefined) => {
	return !!space && tryParseSpaceRef(voice.channel)?.authority === space;
};

const refreshing = new Map<string, Promise<unknown>>();

const MISS_TTL_MS = 5 * 60 * 1000;

const MISSES_MAX = 10_000;

const misses = new Map<string, number>();

const recentlyMissed = (did: string) => {
	const at = misses.get(did);

	if (at === undefined) return false;
	if (Date.now() - at < MISS_TTL_MS) return true;

	misses.delete(did);

	return false;
};

const noteMiss = (did: string) => {
	misses.delete(did);
	misses.set(did, Date.now());

	const oldest = misses.keys().next().value;

	if (misses.size > MISSES_MAX && oldest !== undefined) misses.delete(oldest);
};

export const forgetProfileMisses = (): void => {
	misses.clear();
};

export type HydrateOptions = {
	refresh?: ReadonlySet<string>;
	voiceIn?: string;
};

export type AuthoredMessage = {
	author: string;
	community: string | null;
	bridged: BridgedAttribution | null;
};

const BSKY_PROFILE = "app.bsky.actor.profile";

const BOT_LABEL = "bot";

const selfLabelled = (colibri: ColibriProfile | null, value: string) => {
	const labels = colibri?.labels as { values?: unknown } | undefined;

	if (!Array.isArray(labels?.values)) return false;

	return labels.values.some((label: unknown) => (label as { val?: unknown } | null)?.val === value);
};

const resolve = (colibri: ColibriProfile | null, bsky: BlueskyProfile | null) => {
	const synced = colibri?.syncBluesky ?? colibri === null;

	return {
		displayName: (synced ? bsky?.displayName : colibri?.displayName) ?? undefined,
		description: (synced ? bsky?.description : colibri?.description) ?? undefined,
		pronouns: colibri?.pronouns || (synced ? bsky?.pronouns : undefined) || undefined,
		avatarCid: blobCid(synced ? bsky?.avatar : colibri?.avatar),
		bannerCid: blobCid(synced ? bsky?.banner : colibri?.banner),
		theme: colibri?.theme,
		preferredBadge: colibri?.preferredBadge,
		syncBluesky: Boolean(colibri?.syncBluesky),
		isBot: selfLabelled(colibri, BOT_LABEL),
	};
};

export class ActorViews {
	constructor(private readonly ctx: AppContext) {}

	private blobUrl(
		did: string,
		cid: string | null,
		variant: "avatar" | "banner",
	): string | undefined {
		if (!cid) return undefined;

		const url = new URL("/xrpc/social.colibri.beta.blob.get", this.ctx.config.PUBLIC_URL);

		url.searchParams.set("did", did);
		url.searchParams.set("cid", cid);
		url.searchParams.set("variant", variant);

		return url.toString();
	}

	private isOwnPds(pds: string): boolean {
		return URL.parse(pds)?.origin === URL.parse(this.ctx.config.PDS_URL)?.origin;
	}

	private async cachedProfiles(dids: string[]) {
		if (dids.length === 0) {
			return new Map<string, { colibri: unknown; bsky: unknown; fetchedAt: string }>();
		}

		const rows = await this.ctx.database.db
			.select()
			.from(this.ctx.database.tables.profileCache)
			.where(inArray(this.ctx.database.tables.profileCache.did, dids));

		return new Map(rows.map((row) => [row.did, row]));
	}

	private async fetchProfile(
		did: string,
	): Promise<{ colibri: unknown; bsky: unknown } | undefined> {
		const pds = (await this.ctx.identity.resolveDid(did).catch(() => null))?.pds;

		if (!pds) {
			noteMiss(did);

			return undefined;
		}

		const client = this.isOwnPds(pds) ? this.ctx.pds : new PdsClient({ service: pds });

		const record = (collection: string) => {
			return client
				.getPublicRecord<{ value: unknown }>(did, collection, "self")
				.then((found) => found.value)
				.catch((err) => {
					if (err instanceof XrpcError && err.isNotFound) return null;

					throw err;
				});
		};

		let colibri: unknown;
		let bsky: unknown;

		try {
			[colibri, bsky] = await Promise.all([record(COLLECTIONS.profile), record(BSKY_PROFILE)]);
		} catch {
			noteMiss(did);

			return undefined;
		}

		misses.delete(did);

		await this.ctx.database.db
			.insert(this.ctx.database.tables.profileCache)
			.values({
				did,
				colibri: (colibri as Record<string, unknown>) ?? null,
				bsky: (bsky as Record<string, unknown>) ?? null,
				fetchedAt: new Date().toISOString(),
			})
			.onConflictDoUpdate({
				target: this.ctx.database.tables.profileCache.did,
				set: {
					colibri: (colibri as Record<string, unknown>) ?? null,
					bsky: (bsky as Record<string, unknown>) ?? null,
					fetchedAt: new Date().toISOString(),
				},
			})
			.catch((error: unknown) => {
				this.ctx.log.warn({ did, err: error }, "profile.cacheWriteFailed");
			});

		return { colibri, bsky };
	}

	spaceBlobUrl(
		did: string,
		cid: string,
		space: string,
		viewer: string | null,
		variant?: Variant,
	): string {
		const url = new URL("/xrpc/social.colibri.beta.blob.get", this.ctx.config.PUBLIC_URL);

		url.searchParams.set("did", did);
		url.searchParams.set("cid", cid);
		url.searchParams.set("space", space);

		if (variant) url.searchParams.set("variant", variant);

		return viewer ? this.signForViewer(url.toString(), viewer) : url.toString();
	}

	signForViewer(url: string, viewer: string): string {
		return signBlobUrl(this.ctx.config.SIGNING_KEY, url, viewer, Math.floor(Date.now() / 1000));
	}

	resolveMessageAuthor(
		message: AuthoredMessage,
		profile: ProfileView | undefined,
		space: string,
		viewer: string | null,
	): ProfileView | undefined {
		if (!profile || !message.bridged || message.author !== message.community) return profile;

		const cid = blobCid(message.bridged.avatar);

		return this.bridgedProfile(
			profile,
			message.bridged,
			cid ? this.spaceBlobUrl(message.community, cid, space, viewer) : undefined,
		);
	}

	notificationAuthors(): NotificationAuthors {
		return {
			hydrate: (dids) => this.hydrate(dids),
			resolveMessageAuthor: (message, profile, recipient) =>
				this.resolveMessageAuthor(message, profile, message.space, recipient) ?? profile,
		};
	}

	bridgedProfile(
		community: ProfileView,
		attribution: BridgedAttribution,
		avatarUrl: string | undefined,
	): ProfileView {
		return {
			did: community.did,
			handle: community.handle,
			displayName: attribution.name,
			avatar: asUriOrUndefined(avatarUrl),
			isBot: false,
			syncBluesky: false,
			bridge: {
				registration: asTid(attribution.registration),
				platform: attribution.platform,
				remoteId: attribution.remoteId,
			},
		};
	}

	async hydrate(
		dids: readonly string[],
		options: HydrateOptions = {},
	): Promise<Map<string, ProfileView>> {
		const unique = [...new Set(dids)];

		if (unique.length === 0) return new Map();

		const cached = await this.cachedProfiles(unique);

		const blocking = unique.filter((did) => {
			return options.refresh?.has(did) || (!cached.get(did) && !recentlyMissed(did));
		});

		const stale = unique.filter((did) => {
			const row = cached.get(did);

			return (
				!!row &&
				!options.refresh?.has(did) &&
				!recentlyMissed(did) &&
				Date.now() - new Date(row.fetchedAt).getTime() > CACHE_TTL_MS
			);
		});

		this.refreshInBackground(stale);

		const [fetchedEntries, activities, handles, presenceRows, voices] = await Promise.all([
			mapWithConcurrency(
				blocking,
				this.ctx.config.PROFILE_FETCH_CONCURRENCY,
				async (did) => [did, await this.fetchProfile(did)] as const,
			),
			loadActivities(this.ctx, unique),
			this.ctx.identity.resolveVerifiedHandles(unique).catch(() => new Map<string, null>()),
			this.presenceRows(unique),
			options.voiceIn ? loadVoiceStates(this.ctx, unique) : new Map<string, VoiceState>(),
		]);

		const fetched = new Map(
			fetchedEntries.flatMap(([did, profile]) => (profile ? [[did, profile] as const] : [])),
		);

		const out = new Map<string, ProfileView>();

		for (const did of unique) {
			const source = fetched.get(did) ?? cached.get(did) ?? { colibri: null, bsky: null };

			const resolved = resolve(
				(source.colibri as ColibriProfile) ?? null,
				(source.bsky as BlueskyProfile) ?? null,
			);

			const handle = handles.get(did) ?? null;
			const presenceRow = presenceRows.get(did);

			const voice = voices.get(did);

			const presence = presenceRow
				? {
						...presenceOf(presenceRow, activities.get(did) ?? []),
						voice: voice && inSpace(voice, options.voiceIn) ? voice : undefined,
					}
				: undefined;

			out.set(did, {
				did: asDid(did),
				handle: asHandle(handle ?? "handle.invalid"),
				displayName: resolved.displayName ?? handle ?? did,
				description: resolved.description,
				pronouns: resolved.pronouns,
				avatar: asUriOrUndefined(this.blobUrl(did, resolved.avatarCid, "avatar")),
				banner: asUriOrUndefined(this.blobUrl(did, resolved.bannerCid, "banner")),
				isBot: resolved.isBot,
				syncBluesky: resolved.syncBluesky,
				theme: resolved.theme,
				preferredBadge: resolved.preferredBadge,
				presence,
			});
		}

		return out;
	}

	private refreshInBackground(dids: readonly string[]): void {
		for (const did of dids) {
			if (refreshing.has(did)) continue;

			const running = this.fetchProfile(did)
				.catch((error: unknown) => this.ctx.log.warn({ did, err: error }, "profile.refreshFailed"))
				.finally(() => refreshing.delete(did));

			refreshing.set(did, running);
		}
	}

	async isBot(did: string): Promise<boolean> {
		const profile = await this.fetchProfile(did);

		return selfLabelled((profile?.colibri as ColibriProfile | null) ?? null, BOT_LABEL);
	}

	async one(did: string, options: HydrateOptions = {}): Promise<ProfileView> {
		const map = await this.hydrate([did], options);

		return map.get(did) as ProfileView;
	}

	private async presenceRows(dids: readonly string[]): Promise<Map<string, PresenceRow>> {
		if (dids.length === 0) return new Map();

		const rows = await this.ctx.database.db
			.select()
			.from(this.ctx.database.tables.userPresence)
			.where(inArray(this.ctx.database.tables.userPresence.did, [...dids]));

		return new Map(rows.map((row) => [row.did, row]));
	}
}
