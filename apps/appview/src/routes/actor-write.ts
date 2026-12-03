import { AtUri } from "@atproto/syntax";
import { InvalidRequestError } from "@atproto/xrpc-server";
import type {
	ListeningSource,
	NotificationLevel,
	OnlineState,
	ReactionEmojiRef,
} from "@colibri-social/appview-db";
import { emojiRegistry } from "@colibri-social/emoji";
import {
	asDatetime,
	encodeMuteSubject,
	isThreadSpaceType,
	social,
	spaceTypeOf,
} from "@colibri-social/lexicons";
import {
	DEFAULT_NOTIFICATION_LEVEL,
	isListeningSource,
	isNotificationLevel,
	toStoredClientPreferences,
	toStoredComposerState,
} from "@colibri-social/projections";
import { nextTid, parseSpaceRef, SpaceCredentialError } from "@colibri-social/space";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { announceActivity, setActivitySharing } from "../activity.js";
import { announceToCommunities, preferencesEvent, presenceEvent } from "../announce.js";
import type { AppContext } from "../context.js";
import { isOnlineState, presenceOf } from "../presence.js";
import { route } from "../route.js";
import { loadActorActivities } from "../views/activity.js";
import { toGifFavorite } from "../views/gif.js";
import { loadVoiceState } from "../views/voice-state.js";
import { findSoleOwnedCommunities, loadPreferences } from "./actor.js";
import type { RouteDeps } from "./types.js";

type Preferences = social.colibri.beta.actor.defs.Preferences;
type Presence = social.colibri.beta.actor.defs.Presence;
type Mute = social.colibri.beta.actor.defs.Mute;
type LeftThread = social.colibri.beta.actor.defs.LeftThread;
type Block = social.colibri.beta.actor.defs.Block;

const soleOwnerOfCommunity = () => {
	return new InvalidRequestError(
		"you solely own at least one community and must transfer or delete it before deleting your account",
		"SoleOwnerOfCommunity",
	);
};

const assertNotificationLevel = (value: string): NotificationLevel => {
	if (!isNotificationLevel(value)) {
		throw new InvalidRequestError(`unknown notification level '${value}'`, "InvalidRequest");
	}

	return value;
};

const assertListeningSource = (value: string): ListeningSource => {
	if (!isListeningSource(value)) {
		throw new InvalidRequestError(`unknown listening source '${value}'`, "InvalidRequest");
	}

	return value;
};

const assertOnlineState = (value: string): OnlineState => {
	if (!isOnlineState(value)) {
		throw new InvalidRequestError(`unknown online state '${value}'`, "InvalidRequest");
	}

	return value;
};

const assertStatusCustomEmoji = (ref: { uri: string; cid?: string }): ReactionEmojiRef => {
	const collection = collectionOf(ref.uri);

	if (!collection || emojiRegistry.forCollection(collection)?.kind !== "item") {
		throw new InvalidRequestError(
			`status custom emoji '${ref.uri}' is not an emoji record`,
			"InvalidRequest",
		);
	}

	return ref.cid === undefined ? { uri: ref.uri } : { uri: ref.uri, cid: ref.cid };
};

const collectionOf = (uri: string): string | undefined => {
	try {
		const parsed = new AtUri(uri);

		return parsed.rkey ? parsed.collection : undefined;
	} catch {
		return undefined;
	}
};

const announcePreferences = async (ctx: AppContext, did: string): Promise<Preferences> => {
	const preferences = await loadPreferences(ctx, did);

	ctx.announce.toUser(did, preferencesEvent(preferences));

	return preferences;
};

export const handlePutSettings = async (
	ctx: AppContext,
	callerDid: string,
	input: {
		notificationLevel?: string;
		communityOrder?: string[];
		gifFavorites?: social.colibri.beta.embed.defs.GifView[];
		shareActivity?: boolean;
		listeningSource?: string;
		clientPreferences?: social.colibri.beta.actor.defs.ClientPreferences;
		composerState?: social.colibri.beta.actor.defs.ComposerState;
	},
): Promise<{ preferences: Preferences }> => {
	const notificationLevel =
		input.notificationLevel === undefined
			? undefined
			: assertNotificationLevel(input.notificationLevel);

	const listeningSource =
		input.listeningSource === undefined ? undefined : assertListeningSource(input.listeningSource);

	const [existing] = await ctx.database.db
		.select()
		.from(ctx.database.tables.actorSettings)
		.where(eq(ctx.database.tables.actorSettings.did, callerDid))
		.limit(1);

	const row = {
		did: callerDid,
		notificationLevel:
			notificationLevel ?? existing?.notificationLevel ?? DEFAULT_NOTIFICATION_LEVEL,
		communityOrder: input.communityOrder ?? existing?.communityOrder ?? [],
		gifFavorites: input.gifFavorites?.map(toGifFavorite) ?? existing?.gifFavorites ?? [],
		shareActivity: input.shareActivity ?? existing?.shareActivity ?? false,
		listeningSource: listeningSource ?? existing?.listeningSource ?? ("all" as const),
		clientPreferences:
			input.clientPreferences === undefined
				? (existing?.clientPreferences ?? {})
				: toStoredClientPreferences(input.clientPreferences),
		composerState:
			input.composerState === undefined
				? (existing?.composerState ?? {})
				: toStoredComposerState(input.composerState),
	};

	await ctx.database.db
		.insert(ctx.database.tables.actorSettings)
		.values(row)
		.onConflictDoUpdate({ target: ctx.database.tables.actorSettings.did, set: row });

	if (row.shareActivity !== (existing?.shareActivity ?? false)) {
		const changed = setActivitySharing(ctx, callerDid, row.shareActivity).catch((error: unknown) =>
			ctx.log.warn({ err: error }, "activity.sharingChangeFailed"),
		);

		if (!row.shareActivity) await changed;
	} else if (row.shareActivity && row.listeningSource !== (existing?.listeningSource ?? "all")) {
		await announceActivity(ctx, callerDid).catch((error: unknown) =>
			ctx.log.warn({ err: error }, "activity.listeningSourceChangeFailed"),
		);
	}

	return { preferences: await announcePreferences(ctx, callerDid) };
};

export const handlePutSpaceNotification = async (
	ctx: AppContext,
	callerDid: string,
	input: { community: string; level?: string; removeLevel?: boolean },
): Promise<{ preferences: Preferences }> => {
	const table = ctx.database.tables.spaceNotifications;

	if (input.level !== undefined) {
		const level = assertNotificationLevel(input.level);

		await ctx.database.db
			.insert(table)
			.values({ did: callerDid, community: input.community, level })
			.onConflictDoUpdate({ target: [table.did, table.community], set: { level } });
	} else if (input.removeLevel === true) {
		await ctx.database.db
			.delete(table)
			.where(and(eq(table.did, callerDid), eq(table.community, input.community)));
	} else {
		throw new InvalidRequestError("give either a level or removeLevel", "InvalidRequest");
	}

	return { preferences: await announcePreferences(ctx, callerDid) };
};

export const handlePutSpaceModeration = async (
	ctx: AppContext,
	callerDid: string,
	input: { community: string; hideModeratedMessages?: boolean; remove?: boolean },
): Promise<{ preferences: Preferences }> => {
	const table = ctx.database.tables.spaceModerations;

	if (input.hideModeratedMessages !== undefined) {
		const hideModeratedMessages = input.hideModeratedMessages;

		await ctx.database.db
			.insert(table)
			.values({ did: callerDid, community: input.community, hideModeratedMessages })
			.onConflictDoUpdate({
				target: [table.did, table.community],
				set: { hideModeratedMessages },
			});
	} else if (input.remove === true) {
		await ctx.database.db
			.delete(table)
			.where(and(eq(table.did, callerDid), eq(table.community, input.community)));
	} else {
		throw new InvalidRequestError("give either hideModeratedMessages or remove", "InvalidRequest");
	}

	return { preferences: await announcePreferences(ctx, callerDid) };
};

const latestPerThread = (entries: readonly LeftThread[]): Map<string, string> => {
	const latest = new Map<string, string>();

	for (const entry of entries) {
		if (!isThreadSpaceType(spaceTypeOf(entry.thread) ?? "")) {
			throw new InvalidRequestError(`'${entry.thread}' is not a thread`, "InvalidRequest");
		}

		const known = latest.get(entry.thread);

		if (known === undefined || Date.parse(entry.leftAt) > Date.parse(known)) {
			latest.set(entry.thread, entry.leftAt);
		}
	}

	return latest;
};

const pingedSince = async (
	ctx: AppContext,
	callerDid: string,
	latest: ReadonlyMap<string, string>,
): Promise<Set<string>> => {
	if (latest.size === 0) return new Set();

	const table = ctx.database.tables.notifications;

	const rows = await ctx.database.db
		.select({ space: table.space, indexedAt: table.indexedAt })
		.from(table)
		.where(
			and(
				eq(table.recipient, callerDid),
				inArray(table.space, [...latest.keys()]),
				inArray(table.kind, ["mention", "reply"]),
			),
		);

	const pinged = new Set<string>();

	for (const row of rows) {
		const leftAt = latest.get(row.space);

		if (leftAt !== undefined && Date.parse(row.indexedAt) > Date.parse(leftAt)) {
			pinged.add(row.space);
		}
	}

	return pinged;
};

type Transaction = Parameters<Parameters<AppContext["database"]["db"]["transaction"]>[0]>[0];

const replaceMutes = async (
	tx: Transaction,
	ctx: AppContext,
	callerDid: string,
	mutes: readonly Mute[],
) => {
	const rows = mutes.map((mute) => ({
		did: callerDid,
		rkey: nextTid(),
		subject: encodeMuteSubject(mute.subject),
		createdAt: mute.createdAt,
	}));

	const table = ctx.database.tables.mutes;
	const keep = rows.map((row) => row.subject);

	await tx
		.delete(table)
		.where(
			keep.length === 0
				? eq(table.did, callerDid)
				: and(eq(table.did, callerDid), notInArray(table.subject, keep)),
		);

	for (const row of rows) {
		await tx
			.insert(table)
			.values(row)
			.onConflictDoUpdate({
				target: [table.did, table.subject],
				set: { createdAt: row.createdAt },
			});
	}
};

const leftThreadRows = async (
	ctx: AppContext,
	callerDid: string,
	leftThreads: readonly LeftThread[],
) => {
	const latest = latestPerThread(leftThreads);
	const pinged = await pingedSince(ctx, callerDid, latest);

	return [...latest]
		.filter(([space]) => !pinged.has(space))
		.map(([space, leftAt]) => ({ did: callerDid, space, leftAt }));
};

const replaceLeftThreads = async (
	tx: Transaction,
	ctx: AppContext,
	callerDid: string,
	rows: ReadonlyArray<{ did: string; space: string; leftAt: string }>,
) => {
	const table = ctx.database.tables.leftThreads;
	const keep = rows.map((row) => row.space);

	await tx
		.delete(table)
		.where(
			keep.length === 0
				? eq(table.did, callerDid)
				: and(eq(table.did, callerDid), notInArray(table.space, keep)),
		);

	for (const row of rows) {
		await tx
			.insert(table)
			.values(row)
			.onConflictDoUpdate({
				target: [table.did, table.space],
				set: { leftAt: row.leftAt },
			});
	}
};

export const handlePutMutes = async (
	ctx: AppContext,
	callerDid: string,
	input: { mutes?: readonly Mute[]; leftThreads?: readonly LeftThread[] },
): Promise<{ preferences: Preferences }> => {
	const leftRows =
		input.leftThreads === undefined
			? undefined
			: await leftThreadRows(ctx, callerDid, input.leftThreads);

	await ctx.database.db.transaction(async (tx) => {
		if (input.mutes !== undefined) await replaceMutes(tx, ctx, callerDid, input.mutes);
		if (leftRows !== undefined) await replaceLeftThreads(tx, ctx, callerDid, leftRows);
	});

	return { preferences: await announcePreferences(ctx, callerDid) };
};

const replaceBlocks = async (
	tx: Transaction,
	ctx: AppContext,
	callerDid: string,
	blocks: readonly Block[],
) => {
	const latest = new Map<string, string>();

	for (const block of blocks) {
		if (block.subject !== callerDid) latest.set(block.subject, block.createdAt);
	}

	const table = ctx.database.tables.blocks;
	const keep = [...latest.keys()];

	await tx
		.delete(table)
		.where(
			keep.length === 0
				? eq(table.did, callerDid)
				: and(eq(table.did, callerDid), notInArray(table.subject, keep)),
		);

	for (const [subject, createdAt] of latest) {
		await tx
			.insert(table)
			.values({ did: callerDid, rkey: nextTid(), subject, createdAt })
			.onConflictDoUpdate({
				target: [table.did, table.subject],
				set: { createdAt },
			});
	}
};

export const handlePutBlocks = async (
	ctx: AppContext,
	callerDid: string,
	input: { blocks: readonly Block[] },
): Promise<{ preferences: Preferences }> => {
	await ctx.database.db.transaction(async (tx) => {
		await replaceBlocks(tx, ctx, callerDid, input.blocks);
	});

	return { preferences: await announcePreferences(ctx, callerDid) };
};

export const handleSetStatus = async (
	ctx: AppContext,
	callerDid: string,
	input: {
		text?: string;
		emoji?: string;
		customEmoji?: { uri: string; cid?: string };
		removeCustomEmoji?: boolean;
		expiresAt?: string;
		removeExpiresAt?: boolean;
		showWhileOffline?: boolean;
		onlineState?: string;
	},
): Promise<{ presence: Presence }> => {
	const onlineState =
		input.onlineState === undefined ? undefined : assertOnlineState(input.onlineState);

	const customEmoji =
		input.customEmoji === undefined ? undefined : assertStatusCustomEmoji(input.customEmoji);

	const [existing] = await ctx.database.db
		.select()
		.from(ctx.database.tables.userPresence)
		.where(eq(ctx.database.tables.userPresence.did, callerDid))
		.limit(1);

	const row = {
		did: callerDid,
		derivedState: existing?.derivedState ?? ("offline" as const),
		requestedState: onlineState ?? existing?.requestedState ?? null,
		statusText: input.text ?? existing?.statusText ?? null,
		statusEmoji: input.emoji ?? existing?.statusEmoji ?? null,
		statusCustomEmoji:
			customEmoji ?? (input.removeCustomEmoji ? null : (existing?.statusCustomEmoji ?? null)),
		statusExpiresAt:
			input.expiresAt ?? (input.removeExpiresAt ? null : (existing?.statusExpiresAt ?? null)),
		statusShowWhileOffline: input.showWhileOffline ?? existing?.statusShowWhileOffline ?? false,
		updatedAt: new Date().toISOString(),
	};

	await ctx.database.db
		.insert(ctx.database.tables.userPresence)
		.values(row)
		.onConflictDoUpdate({ target: ctx.database.tables.userPresence.did, set: row });

	const presence = presenceOf(
		row,
		await loadActorActivities(ctx, callerDid),
		await loadVoiceState(ctx, callerDid),
	);

	await announceToCommunities(ctx, callerDid, presenceEvent(callerDid, presence));

	return { presence };
};

const grantErrorFor = (cause: unknown): InvalidRequestError => {
	if (cause instanceof SpaceCredentialError) {
		switch (cause.reason) {
			case "refused":
				return new InvalidRequestError(cause.message, "NotAuthorized");
			case "spaceDeleted":
				return new InvalidRequestError(cause.message, "SpaceNotFound");
			case "noDelegationToken":
				return new InvalidRequestError(cause.message, "InvalidDelegationToken");
			default:
				return new InvalidRequestError(cause.message, "UpstreamFailure");
		}
	}

	return new InvalidRequestError(
		cause instanceof Error ? cause.message : "could not exchange the delegation token",
		"UpstreamFailure",
	);
};

export const handleGrantSpaceAccess = async (
	ctx: AppContext,
	callerDid: string,
	input: { space: string; delegationToken: string },
) => {
	let ref: ReturnType<typeof parseSpaceRef>;

	try {
		ref = parseSpaceRef(input.space);
	} catch {
		throw new InvalidRequestError(
			`'${input.space}' is not a valid space reference`,
			"InvalidRequest",
		);
	}

	if (ref.authority !== callerDid) {
		throw new InvalidRequestError("you may only grant access to your own spaces", "NotAuthorized");
	}

	if (!input.delegationToken.trim()) {
		throw new InvalidRequestError("delegationToken is required", "InvalidRequest");
	}

	let credential: Awaited<ReturnType<typeof ctx.spaceCredentials.acquireWith>>;

	try {
		credential = await ctx.spaceCredentials.acquireWith(ref.uri, input.delegationToken);
	} catch (cause) {
		throw grantErrorFor(cause);
	}

	ctx.sync.wake(ref.uri);

	await ctx.spaces.register({
		uri: ref.uri,
		community: null,
		host: await ctx.hosts.hostFor(ref.authority),
	});

	ctx.sync.notifyWrite(ref.uri, ref.authority);

	return { expiresAt: asDatetime(credential.expiresAt.toISOString()) };
};

export const handleDeleteAccount = async (
	ctx: AppContext,
	callerDid: string,
): Promise<{ deleted: number }> => {
	const soleOwned = await findSoleOwnedCommunities(ctx, callerDid);

	if (soleOwned.length > 0) throw soleOwnerOfCommunity();

	const tables = ctx.database.tables;

	const purges = [
		{ table: tables.notifications, column: tables.notifications.recipient },
		{ table: tables.notificationClears, column: tables.notificationClears.did },
		{ table: tables.pushSubscriptions, column: tables.pushSubscriptions.actor },
		{ table: tables.mutes, column: tables.mutes.did },
		{ table: tables.blocks, column: tables.blocks.did },
		{ table: tables.leftThreads, column: tables.leftThreads.did },
		{ table: tables.actorSettings, column: tables.actorSettings.did },
		{ table: tables.spaceNotifications, column: tables.spaceNotifications.did },
		{ table: tables.spaceModerations, column: tables.spaceModerations.did },
		{ table: tables.remoteSpaces, column: tables.remoteSpaces.did },
		{ table: tables.readCursors, column: tables.readCursors.did },
		{ table: tables.emojiFollows, column: tables.emojiFollows.follower },
		{ table: tables.userPresence, column: tables.userPresence.did },
		{ table: tables.actorActivity, column: tables.actorActivity.did },
		{ table: tables.profileCache, column: tables.profileCache.did },
	];

	const deleted = await ctx.database.db.transaction(async (tx) => {
		let total = 0;

		for (const { table, column } of purges) {
			const rows = await tx.delete(table).where(eq(column, callerDid)).returning();

			total += rows.length;
		}

		return total;
	});

	return { deleted };
};

export const registerActorWriteRoutes = ({ server, ctx, auth }: RouteDeps): void => {
	route(server, social.colibri.beta.actor.putSettings, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handlePutSettings(ctx, caller.credentials.did, input.body),
		}),
	});

	route(server, social.colibri.beta.actor.putMutes, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handlePutMutes(ctx, caller.credentials.did, input.body),
		}),
	});

	route(server, social.colibri.beta.actor.putBlocks, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handlePutBlocks(ctx, caller.credentials.did, input.body),
		}),
	});

	route(server, social.colibri.beta.actor.putSpaceNotification, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handlePutSpaceNotification(ctx, caller.credentials.did, input.body),
		}),
	});

	route(server, social.colibri.beta.actor.putSpaceModeration, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handlePutSpaceModeration(ctx, caller.credentials.did, input.body),
		}),
	});

	route(server, social.colibri.beta.actor.setStatus, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleSetStatus(ctx, caller.credentials.did, input.body),
		}),
	});

	route(server, social.colibri.beta.actor.grantSpaceAccess, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleGrantSpaceAccess(ctx, caller.credentials.did, input.body),
		}),
	});

	route(server, social.colibri.beta.actor.deleteAccount, {
		auth: auth.required,
		handler: async ({ auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleDeleteAccount(ctx, caller.credentials.did),
		}),
	});
};
