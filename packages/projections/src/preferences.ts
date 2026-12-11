import type {
	ClientPreferences,
	ComposerState,
	GifFavorite,
	ListeningSource,
	NotificationLevel,
} from "@colibri-social/appview-db";
import type { social } from "@colibri-social/lexicons";

type ClientPreferencesIn = Omit<social.colibri.beta.actor.defs.ClientPreferences, "$type">;
type ComposerStateIn = Omit<social.colibri.beta.actor.defs.ComposerState, "$type">;
type GifViewIn = social.colibri.beta.embed.defs.GifView;

const NOTIFICATION_LEVELS: ReadonlySet<string> = new Set<NotificationLevel>([
	"all",
	"mentionsAndReplies",
	"nothing",
]);

export const DEFAULT_NOTIFICATION_LEVEL: NotificationLevel = "mentionsAndReplies";

export const isNotificationLevel = (value: string): value is NotificationLevel => {
	return NOTIFICATION_LEVELS.has(value);
};

const LISTENING_SOURCE_VALUES: ReadonlySet<string> = new Set<ListeningSource>([
	"all",
	"teal.fm",
	"rocksky.app",
	"atradio.fm",
]);

export const isListeningSource = (value: string): value is ListeningSource => {
	return LISTENING_SOURCE_VALUES.has(value);
};

const withoutUndefined = <T extends object>(value: T): T => {
	return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
};

export const toGifFavorite = (gif: GifViewIn): GifFavorite => {
	return {
		id: gif.id,
		url: gif.url,
		previewUrl: gif.previewUrl,
		width: gif.width,
		height: gif.height,
		...(gif.title === undefined ? {} : { title: gif.title }),
		...(gif.videoUrl === undefined ? {} : { videoUrl: gif.videoUrl }),
		...(gif.mimeType === undefined ? {} : { mimeType: gif.mimeType }),
	};
};

export const toStoredClientPreferences = (value: ClientPreferencesIn): ClientPreferences => {
	return withoutUndefined({
		controls:
			value.controls &&
			withoutUndefined({
				swipeLeftAction: value.controls.swipeLeftAction,
				doubleTapEnabled: value.controls.doubleTapEnabled,
				doubleTapAction: value.controls.doubleTapAction,
				doubleTapReactionEmoji: value.controls.doubleTapReactionEmoji,
				doubleTapReactionCustomEmoji: value.controls.doubleTapReactionCustomEmoji,
			}),
		theme: value.theme,
		messagePreviews: value.messagePreviews,
		linkEmbedsByDefault: value.linkEmbedsByDefault,
		reduceMotion: value.reduceMotion,
		timeFormat: value.timeFormat,
		dateFormat: value.dateFormat,
		gifLoopLimit: value.gifLoopLimit,
		autoplayGifs: value.autoplayGifs,
		soundVolume: value.soundVolume,
		soundVolumes:
			value.soundVolumes &&
			withoutUndefined({
				ping: value.soundVolumes.ping,
				presence: value.soundVolumes.presence,
				mic: value.soundVolumes.mic,
				video: value.soundVolumes.video,
			}),
		warnOnExternalLinks: value.warnOnExternalLinks,
		quietLargeSpaces: value.quietLargeSpaces,
		blueskyClient: value.blueskyClient,
		customBlueskyClientBase: value.customBlueskyClientBase,
		errorReports: value.errorReports,
		developerMode: value.developerMode,
		recordExplorer: value.recordExplorer,
		hideModeratedMessages: value.hideModeratedMessages,
		inboxPresentation: value.inboxPresentation,
		voiceView:
			value.voiceView &&
			withoutUndefined({
				confirmJoin: value.voiceView.confirmJoin,
				showNonVideoParticipants: value.voiceView.showNonVideoParticipants,
				showOwnCamera: value.voiceView.showOwnCamera,
			}),
		experiments: value.experiments && [...value.experiments],
		dismissedLegacyCommunities: value.dismissedLegacyCommunities && [
			...value.dismissedLegacyCommunities,
		],
	});
};

export const toStoredComposerState = (value: ComposerStateIn): ComposerState => {
	return withoutUndefined({
		emojiUsage: value.emojiUsage?.map((use) => ({
			emoji: use.emoji,
			count: use.count,
			lastUsed: use.lastUsed,
		})),
		skinTone: value.skinTone,
		recentGifs: value.recentGifs?.map(toGifFavorite),
	});
};
