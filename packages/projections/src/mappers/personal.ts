import {
	COLLECTIONS,
	encodeMuteSubject,
	SELF,
	SPACE_TYPES,
	social,
} from "@colibri-social/lexicons";
import { and, eq } from "drizzle-orm";
import { emojiSubjectOwner, putEmojiFollow, removeEmojiFollow } from "../emoji-follows.js";
import {
	DEFAULT_NOTIFICATION_LEVEL,
	isListeningSource,
	isNotificationLevel,
	toGifFavorite,
	toStoredClientPreferences,
	toStoredComposerState,
} from "../preferences.js";
import type { Projector } from "../projector.js";
import { mergeReadCursors } from "../read-cursors.js";

const PERSONAL = [SPACE_TYPES.actorPreferences] as const;

export const mute: Projector<social.colibri.beta.actor.mute.Main> = {
	collection: COLLECTIONS.mute,
	writer: "authority",
	spaceTypes: PERSONAL,
	schema: social.colibri.beta.actor.mute,
	put: async (deps, ref, value) => {
		const row = {
			did: ref.author,
			rkey: ref.rkey,
			subject: encodeMuteSubject(value.subject),
			createdAt: value.createdAt,
		};

		await deps.db
			.insert(deps.tables.mutes)
			.values(row)
			.onConflictDoUpdate({
				target: [deps.tables.mutes.did, deps.tables.mutes.subject],
				set: row,
			});
	},
	remove: async (deps, ref) => {
		await deps.db
			.delete(deps.tables.mutes)
			.where(and(eq(deps.tables.mutes.did, ref.author), eq(deps.tables.mutes.rkey, ref.rkey)));
	},
};

export const block: Projector<social.colibri.beta.actor.block.Main> = {
	collection: COLLECTIONS.block,
	writer: "authority",
	spaceTypes: PERSONAL,
	schema: social.colibri.beta.actor.block,
	put: async (deps, ref, value) => {
		const row = {
			did: ref.author,
			rkey: ref.rkey,
			subject: value.subject,
			createdAt: value.createdAt,
		};

		await deps.db
			.insert(deps.tables.blocks)
			.values(row)
			.onConflictDoUpdate({
				target: [deps.tables.blocks.did, deps.tables.blocks.subject],
				set: row,
			});
	},
	remove: async (deps, ref) => {
		await deps.db
			.delete(deps.tables.blocks)
			.where(and(eq(deps.tables.blocks.did, ref.author), eq(deps.tables.blocks.rkey, ref.rkey)));
	},
};

export const settings: Projector<social.colibri.beta.actor.settings.Main> = {
	collection: COLLECTIONS.settings,
	writer: "authority",
	spaceTypes: PERSONAL,
	schema: social.colibri.beta.actor.settings,
	rkey: (ref) => ref.rkey === SELF,
	put: async (deps, ref, value) => {
		const level = value.notificationLevel ?? DEFAULT_NOTIFICATION_LEVEL;
		const listening = value.listeningSource ?? "all";

		const row = {
			did: ref.author,
			notificationLevel: isNotificationLevel(level) ? level : DEFAULT_NOTIFICATION_LEVEL,
			communityOrder: [...(value.communityOrder ?? [])],
			emojiPackOrder: [...(value.emojiPackOrder ?? [])],
			gifFavorites: (value.gifFavorites ?? []).map(toGifFavorite),
			shareActivity: value.shareActivity ?? false,
			listeningSource: isListeningSource(listening) ? listening : ("all" as const),
		};

		await deps.db
			.insert(deps.tables.actorSettings)
			.values(row)
			.onConflictDoUpdate({ target: deps.tables.actorSettings.did, set: row });
	},
	remove: async (deps, ref) => {
		await deps.db
			.update(deps.tables.actorSettings)
			.set({
				notificationLevel: DEFAULT_NOTIFICATION_LEVEL,
				communityOrder: [],
				emojiPackOrder: [],
				gifFavorites: [],
				shareActivity: false,
				listeningSource: "all",
			})
			.where(eq(deps.tables.actorSettings.did, ref.author));
	},
};

export const clientPreferences: Projector<social.colibri.beta.actor.clientPreferences.Main> = {
	collection: COLLECTIONS.clientPreferences,
	writer: "authority",
	spaceTypes: PERSONAL,
	schema: social.colibri.beta.actor.clientPreferences,
	rkey: (ref) => ref.rkey === SELF,
	put: async (deps, ref, value) => {
		const stored = toStoredClientPreferences(value);

		await deps.db
			.insert(deps.tables.actorSettings)
			.values({ did: ref.author, clientPreferences: stored })
			.onConflictDoUpdate({
				target: deps.tables.actorSettings.did,
				set: { clientPreferences: stored },
			});
	},
	remove: async (deps, ref) => {
		await deps.db
			.update(deps.tables.actorSettings)
			.set({ clientPreferences: {} })
			.where(eq(deps.tables.actorSettings.did, ref.author));
	},
};

export const composerState: Projector<social.colibri.beta.actor.composerState.Main> = {
	collection: COLLECTIONS.composerState,
	writer: "authority",
	spaceTypes: PERSONAL,
	schema: social.colibri.beta.actor.composerState,
	rkey: (ref) => ref.rkey === SELF,
	put: async (deps, ref, value) => {
		const stored = toStoredComposerState(value);

		await deps.db
			.insert(deps.tables.actorSettings)
			.values({ did: ref.author, composerState: stored })
			.onConflictDoUpdate({
				target: deps.tables.actorSettings.did,
				set: { composerState: stored },
			});
	},
	remove: async (deps, ref) => {
		await deps.db
			.update(deps.tables.actorSettings)
			.set({ composerState: {} })
			.where(eq(deps.tables.actorSettings.did, ref.author));
	},
};

export const spaceNotification: Projector<social.colibri.beta.actor.spaceNotification.Main> = {
	collection: COLLECTIONS.spaceNotification,
	writer: "authority",
	spaceTypes: PERSONAL,
	schema: social.colibri.beta.actor.spaceNotification,
	rkey: (ref) => ref.rkey.startsWith("did:"),
	put: async (deps, ref, value) => {
		if (!isNotificationLevel(value.level)) return;

		await deps.db
			.insert(deps.tables.spaceNotifications)
			.values({ did: ref.author, community: ref.rkey, level: value.level })
			.onConflictDoUpdate({
				target: [deps.tables.spaceNotifications.did, deps.tables.spaceNotifications.community],
				set: { level: value.level },
			});
	},
	remove: async (deps, ref) => {
		await deps.db
			.delete(deps.tables.spaceNotifications)
			.where(
				and(
					eq(deps.tables.spaceNotifications.did, ref.author),
					eq(deps.tables.spaceNotifications.community, ref.rkey),
				),
			);
	},
};

export const spaceModeration: Projector<social.colibri.beta.actor.spaceModeration.Main> = {
	collection: COLLECTIONS.spaceModeration,
	writer: "authority",
	spaceTypes: PERSONAL,
	schema: social.colibri.beta.actor.spaceModeration,
	rkey: (ref) => ref.rkey.startsWith("did:"),
	put: async (deps, ref, value) => {
		await deps.db
			.insert(deps.tables.spaceModerations)
			.values({
				did: ref.author,
				community: ref.rkey,
				hideModeratedMessages: value.hideModeratedMessages,
			})
			.onConflictDoUpdate({
				target: [deps.tables.spaceModerations.did, deps.tables.spaceModerations.community],
				set: { hideModeratedMessages: value.hideModeratedMessages },
			});
	},
	remove: async (deps, ref) => {
		await deps.db
			.delete(deps.tables.spaceModerations)
			.where(
				and(
					eq(deps.tables.spaceModerations.did, ref.author),
					eq(deps.tables.spaceModerations.community, ref.rkey),
				),
			);
	},
};

export const remoteSpace: Projector<social.colibri.beta.actor.remoteSpace.Main> = {
	collection: COLLECTIONS.remoteSpace,
	writer: "authority",
	spaceTypes: PERSONAL,
	schema: social.colibri.beta.actor.remoteSpace,
	rkey: (ref) => ref.rkey.startsWith("did:"),
	put: async (deps, ref, value) => {
		const row = {
			did: ref.author,
			community: ref.rkey,
			managingApp: value.managingApp,
			joinedAt: value.joinedAt,
		};

		await deps.db
			.insert(deps.tables.remoteSpaces)
			.values(row)
			.onConflictDoUpdate({
				target: [deps.tables.remoteSpaces.did, deps.tables.remoteSpaces.community],
				set: { managingApp: row.managingApp, joinedAt: row.joinedAt },
			});
	},
	remove: async (deps, ref) => {
		await deps.db
			.delete(deps.tables.remoteSpaces)
			.where(
				and(
					eq(deps.tables.remoteSpaces.did, ref.author),
					eq(deps.tables.remoteSpaces.community, ref.rkey),
				),
			);
	},
};

export const readCursors: Projector<social.colibri.beta.channel.read.Main> = {
	collection: COLLECTIONS.channelRead,
	writer: "authority",
	spaceTypes: PERSONAL,
	schema: social.colibri.beta.channel.read,
	put: async (deps, ref, value) => {
		await mergeReadCursors(deps, ref.author, value.community, value.cursors);
	},
	remove: async (deps, ref) => {
		await deps.db
			.delete(deps.tables.readCursors)
			.where(
				and(
					eq(deps.tables.readCursors.did, ref.author),
					eq(deps.tables.readCursors.community, ref.rkey),
				),
			);
	},
};

export const emojiFollow: Projector<social.colibri.beta.emoji.follow.Main> = {
	collection: COLLECTIONS.emojiFollow,
	writer: "authority",
	spaceTypes: PERSONAL,
	schema: social.colibri.beta.emoji.follow,
	put: async (deps, ref, value) => {
		const subjectOwner = emojiSubjectOwner(value.subject);

		if (!subjectOwner || subjectOwner === ref.author) return;

		await putEmojiFollow(deps, {
			follower: ref.author,
			rkey: ref.rkey,
			subject: value.subject,
			subjectOwner,
			createdAt: value.createdAt,
		});
	},
	remove: async (deps, ref) => {
		await removeEmojiFollow(deps, ref.author, ref.rkey);
	},
};
