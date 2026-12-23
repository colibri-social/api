import { InvalidRequestError } from "@atproto/xrpc-server";
import type { ClientPreferences } from "@colibri-social/appview-db";
import {
	asAtUri,
	asDatetime,
	asDid,
	asSpaceRef,
	decodeMuteSubject,
	social,
} from "@colibri-social/lexicons";
import { DEFAULT_NOTIFICATION_LEVEL } from "@colibri-social/projections";
import { and, asc, count, eq, inArray, ne, or } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import { route } from "../route.js";
import { ActorViews } from "../views/actor.js";
import { type CommunityView, CommunityViews } from "../views/community.js";
import { toGifView } from "../views/gif.js";
import { countMembers } from "./community.js";
import type { RouteDeps } from "./types.js";

type Preferences = social.colibri.beta.actor.defs.Preferences;
type ProfileView = social.colibri.beta.actor.defs.ProfileView;

const actorNotFound = () => {
	return new InvalidRequestError("no user matches the given DID or handle", "ActorNotFound");
};

const resolveActorDid = async (ctx: BaseContext, identifier: string): Promise<string | null> => {
	if (identifier.startsWith("did:")) return identifier;

	const identity = await ctx.identity.resolveAtIdentifier(identifier).catch(() => null);

	return identity?.did ?? null;
};

export const handleGetProfile = async (
	ctx: BaseContext,
	actors: ActorViews,
	identifier: string,
	callerDid?: string,
): Promise<{ profile: ProfileView }> => {
	const did = await resolveActorDid(ctx, identifier);

	if (!did) throw actorNotFound();

	const refresh = did === callerDid ? new Set([did]) : undefined;

	return { profile: await actors.one(did, { refresh }) };
};

export const loadPreferences = async (
	ctx: BaseContext,
	callerDid: string,
): Promise<Preferences> => {
	const [settings] = await ctx.database.db
		.select()
		.from(ctx.database.tables.actorSettings)
		.where(eq(ctx.database.tables.actorSettings.did, callerDid))
		.limit(1);

	const muteRows = await ctx.database.db
		.select()
		.from(ctx.database.tables.mutes)
		.where(eq(ctx.database.tables.mutes.did, callerDid))
		.orderBy(asc(ctx.database.tables.mutes.createdAt));

	const blockRows = await ctx.database.db
		.select()
		.from(ctx.database.tables.blocks)
		.where(eq(ctx.database.tables.blocks.did, callerDid))
		.orderBy(asc(ctx.database.tables.blocks.createdAt));

	const spaceNotificationRows = await ctx.database.db
		.select()
		.from(ctx.database.tables.spaceNotifications)
		.where(eq(ctx.database.tables.spaceNotifications.did, callerDid))
		.orderBy(asc(ctx.database.tables.spaceNotifications.community));

	const spaceModerationRows = await ctx.database.db
		.select()
		.from(ctx.database.tables.spaceModerations)
		.where(eq(ctx.database.tables.spaceModerations.did, callerDid))
		.orderBy(asc(ctx.database.tables.spaceModerations.community));

	const leftThreadRows = await ctx.database.db
		.select()
		.from(ctx.database.tables.leftThreads)
		.where(eq(ctx.database.tables.leftThreads.did, callerDid))
		.orderBy(asc(ctx.database.tables.leftThreads.leftAt));

	const composerState = settings?.composerState ?? {};

	return {
		notificationLevel: settings?.notificationLevel ?? DEFAULT_NOTIFICATION_LEVEL,
		communityOrder: (settings?.communityOrder ?? []).map(asDid),
		emojiPackOrder: (settings?.emojiPackOrder ?? []).map(asAtUri),
		mutes: muteRows.map((row) => ({
			subject: decodeMuteSubject(row.subject),
			createdAt: asDatetime(row.createdAt),
		})),
		blocks: blockRows.map((row) => ({
			subject: asDid(row.subject),
			createdAt: asDatetime(row.createdAt),
		})),
		gifFavorites: (settings?.gifFavorites ?? []).map(toGifView),
		shareActivity: settings?.shareActivity ?? false,
		listeningSource: settings?.listeningSource ?? "all",
		spaceNotifications: spaceNotificationRows.map((row) => ({
			community: asDid(row.community),
			level: row.level,
		})),
		spaceModerations: spaceModerationRows.map((row) => ({
			community: asDid(row.community),
			hideModeratedMessages: row.hideModeratedMessages,
		})),
		leftThreads: leftThreadRows.map((row) => ({
			thread: asSpaceRef(row.space),
			leftAt: asDatetime(row.leftAt),
		})),
		clientPreferences: clientPreferencesView(settings?.clientPreferences),
		composerState: {
			...(composerState.emojiUsage === undefined
				? {}
				: {
						emojiUsage: composerState.emojiUsage.map((use) => ({
							emoji: use.emoji,
							count: use.count,
							lastUsed: asDatetime(use.lastUsed),
						})),
					}),
			...(composerState.skinTone === undefined ? {} : { skinTone: composerState.skinTone }),
			...(composerState.recentGifs === undefined
				? {}
				: { recentGifs: composerState.recentGifs.map(toGifView) }),
		},
	};
};

const handleGetPreferences = async (
	ctx: BaseContext,
	callerDid: string,
): Promise<{ preferences: Preferences }> => {
	return {
		preferences: await loadPreferences(ctx, callerDid),
	};
};

const controlsView = (
	stored: NonNullable<ClientPreferences["controls"]>,
): social.colibri.beta.actor.defs.Controls => {
	const { doubleTapReactionCustomEmoji, ...rest } = stored;

	return {
		...rest,
		...(doubleTapReactionCustomEmoji
			? { doubleTapReactionCustomEmoji: asAtUri(doubleTapReactionCustomEmoji) }
			: {}),
	};
};

const clientPreferencesView = (
	stored: ClientPreferences | undefined,
): social.colibri.beta.actor.defs.ClientPreferences => {
	const { dismissedLegacyCommunities, controls, ...rest } = stored ?? {};

	return {
		...rest,
		...(controls ? { controls: controlsView(controls) } : {}),
		...(dismissedLegacyCommunities
			? { dismissedLegacyCommunities: dismissedLegacyCommunities.map(asDid) }
			: {}),
	};
};

type UnavailableCommunity = social.colibri.beta.actor.listCommunities.UnavailableCommunity;

export const handleListCommunities = async (
	ctx: BaseContext,
	communities: CommunityViews,
	callerDid: string,
): Promise<{ communities: CommunityView[]; unavailable?: UnavailableCommunity[] }> => {
	const tables = ctx.database.tables;

	const memberships = await ctx.database.db
		.select({ community: tables.members.community, joinedAt: tables.members.joinedAt })
		.from(tables.members)
		.where(eq(tables.members.did, callerDid));

	const joined = new Set(memberships.map((row) => row.community));

	const remoteRows = (
		await ctx.database.db
			.select({
				community: tables.remoteSpaces.community,
				managingApp: tables.remoteSpaces.managingApp,
				joinedAt: tables.remoteSpaces.joinedAt,
			})
			.from(tables.remoteSpaces)
			.where(eq(tables.remoteSpaces.did, callerDid))
	).filter((row) => !joined.has(row.community));

	const [settings] = await ctx.database.db
		.select()
		.from(tables.actorSettings)
		.where(eq(tables.actorSettings.did, callerDid))
		.limit(1);

	const order = settings?.communityOrder ?? [];
	const everyJoin = [...memberships, ...remoteRows];
	const known = new Set(everyJoin.map((row) => row.community));

	const ordered = order.filter((did) => known.has(did));

	const remaining = everyJoin
		.filter((row) => !order.includes(row.community))
		.sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))
		.map((row) => row.community);

	const candidates = [...ordered, ...remaining];
	const localCandidates = candidates.filter((did) => joined.has(did));

	const migrating = new Set(
		localCandidates.length === 0
			? []
			: (
					await ctx.database.db
						.select({
							community: tables.communityMigrations.community,
							target: tables.communityMigrations.target,
						})
						.from(tables.communityMigrations)
						.where(
							and(
								or(
									inArray(tables.communityMigrations.community, localCandidates),
									inArray(tables.communityMigrations.target, localCandidates),
								),
								ne(tables.communityMigrations.state, "done"),
							),
						)
				).flatMap((row) => (row.target ? [row.community, row.target] : [row.community])),
	);

	const [localViews, remoteResults] = await Promise.all([
		Promise.all(
			localCandidates
				.filter((did) => !migrating.has(did))
				.map(async (did) => {
					const row = await ctx.loader.community(did);

					if (!row) return null;

					const authz = await ctx.loader.authz(did, callerDid);
					const total = await countMembers(ctx, did);

					return await communities.community(row, authz, total);
				}),
		),
		remoteRows.length > 0 ? ctx.remoteCommunities.fetch(callerDid, remoteRows) : [],
	]);

	const views = new Map<string, CommunityView>();
	const unavailable: UnavailableCommunity[] = [];

	for (const view of localViews) if (view) views.set(view.did, view);

	for (const result of remoteResults) {
		if (result.kind === "view") views.set(result.view.did, result.view);

		if (result.kind === "unavailable") {
			unavailable.push({ did: asDid(result.did), managingApp: asDid(result.managingApp) });
		}
	}

	const listed = candidates.flatMap((did) => {
		const view = views.get(did);

		return view ? [view] : [];
	});

	return unavailable.length > 0 ? { communities: listed, unavailable } : { communities: listed };
};

export const findSoleOwnedCommunities = async (
	ctx: BaseContext,
	callerDid: string,
): Promise<string[]> => {
	const memberships = await ctx.database.db
		.select()
		.from(ctx.database.tables.members)
		.where(eq(ctx.database.tables.members.did, callerDid));

	const soleOwned: string[] = [];

	for (const membership of memberships) {
		const roles = await ctx.loader.roles(membership.community);
		const protectedRoles = new Set(roles.filter((role) => role.protected).map((role) => role.rkey));

		if (protectedRoles.size === 0) continue;
		if (!membership.roles.some((rkey) => protectedRoles.has(rkey))) continue;

		const others = await ctx.database.db
			.select()
			.from(ctx.database.tables.members)
			.where(
				and(
					eq(ctx.database.tables.members.community, membership.community),
					ne(ctx.database.tables.members.did, callerDid),
				),
			);

		const hasOtherProtectedHolder = others.some((other) =>
			other.roles.some((rkey) => protectedRoles.has(rkey)),
		);

		if (hasOtherProtectedHolder) continue;

		soleOwned.push(membership.community);
	}

	return soleOwned;
};

const handleGetDeletionStatus = async (
	ctx: BaseContext,
	communities: CommunityViews,
	callerDid: string,
): Promise<{ records: number; notifications: number; soleOwnedCommunities: CommunityView[] }> => {
	const [recordsRow] = await ctx.database.db
		.select({ value: count() })
		.from(ctx.database.tables.records)
		.where(eq(ctx.database.tables.records.author, callerDid));

	const [notificationsRow] = await ctx.database.db
		.select({ value: count() })
		.from(ctx.database.tables.notifications)
		.where(eq(ctx.database.tables.notifications.recipient, callerDid));

	const soleOwnedDids = await findSoleOwnedCommunities(ctx, callerDid);
	const soleOwned: CommunityView[] = [];

	for (const did of soleOwnedDids) {
		const row = await ctx.loader.community(did);

		if (!row) continue;

		const authz = await ctx.loader.authz(did, callerDid);
		const total = await countMembers(ctx, did);

		soleOwned.push(await communities.community(row, authz, total));
	}

	return {
		records: recordsRow?.value ?? 0,
		notifications: notificationsRow?.value ?? 0,
		soleOwnedCommunities: soleOwned,
	};
};

export const registerActorRoutes = ({ server, ctx, auth }: RouteDeps): void => {
	const actors = new ActorViews(ctx);
	const communities = new CommunityViews(ctx, actors);

	route(server, social.colibri.beta.actor.getProfile, {
		auth: auth.required,
		handler: async ({ params, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleGetProfile(ctx, actors, params.actor, caller.credentials.did),
		}),
	});

	route(server, social.colibri.beta.actor.getPreferences, {
		auth: auth.required,
		handler: async ({ auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleGetPreferences(ctx, caller.credentials.did),
		}),
	});

	route(server, social.colibri.beta.actor.listCommunities, {
		auth: auth.required,
		handler: async ({ auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleListCommunities(ctx, communities, caller.credentials.did),
		}),
	});

	route(server, social.colibri.beta.actor.getDeletionStatus, {
		auth: auth.required,
		handler: async ({ auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleGetDeletionStatus(ctx, communities, caller.credentials.did),
		}),
	});
};
