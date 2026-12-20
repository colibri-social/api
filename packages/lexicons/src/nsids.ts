export const SPACE_TYPES = {
	communityProfile: "social.colibri.beta.community.profile",
	communityConfiguration: "social.colibri.beta.community.configuration",
	communityMembers: "social.colibri.beta.community.members",
	communityModeration: "social.colibri.beta.community.moderation",
	channelText: "social.colibri.beta.channel.text",
	channelVoice: "social.colibri.beta.channel.voice",
	channelThread: "social.colibri.beta.channel.thread",
	actorPreferences: "social.colibri.beta.actor.preferences",
} as const;

export type SpaceType = (typeof SPACE_TYPES)[keyof typeof SPACE_TYPES];

export const CHANNEL_SPACE_TYPES = [SPACE_TYPES.channelText, SPACE_TYPES.channelVoice] as const;

export type ChannelSpaceType = (typeof CHANNEL_SPACE_TYPES)[number];

const CHANNEL_SPACE_TYPE_SET: ReadonlySet<string> = new Set(CHANNEL_SPACE_TYPES);

export const isChannelSpaceType = (value: string): value is ChannelSpaceType => {
	return CHANNEL_SPACE_TYPE_SET.has(value);
};

export const isThreadSpaceType = (value: string): value is typeof SPACE_TYPES.channelThread => {
	return value === SPACE_TYPES.channelThread;
};

export const COMMUNITY_SPACE_TYPES = [
	SPACE_TYPES.communityProfile,
	SPACE_TYPES.communityConfiguration,
	SPACE_TYPES.communityMembers,
	SPACE_TYPES.communityModeration,
] as const;

export const COLLECTIONS = {
	appview: "social.colibri.beta.actor.appview",
	block: "social.colibri.beta.actor.block",
	bridgeRegistration: "social.colibri.beta.bridge.registration",
	category: "social.colibri.beta.category",
	channel: "social.colibri.beta.channel",
	channelRead: "social.colibri.beta.channel.read",
	messagePlacement: "social.colibri.beta.channel.placement",
	clientPreferences: "social.colibri.beta.actor.clientPreferences",
	community: "social.colibri.beta.community",
	communityHost: "social.colibri.beta.community.host",
	communitySettings: "social.colibri.beta.community.settings",
	composerState: "social.colibri.beta.actor.composerState",
	emojiFollow: "social.colibri.beta.emoji.follow",
	label: "social.colibri.beta.label",
	member: "social.colibri.beta.member",
	message: "social.colibri.beta.message",
	moderation: "social.colibri.beta.moderation",
	mute: "social.colibri.beta.actor.mute",
	reaction: "social.colibri.beta.reaction",
	remoteSpace: "social.colibri.beta.actor.remoteSpace",
	role: "social.colibri.beta.role",
	settings: "social.colibri.beta.actor.settings",
	spaceModeration: "social.colibri.beta.actor.spaceModeration",
	spaceNotification: "social.colibri.beta.actor.spaceNotification",
	thread: "social.colibri.beta.thread",
	threadFollow: "social.colibri.beta.thread.follow",
	profile: "social.colibri.beta.actor.profile",
	presenceActivityGate: "social.colibri.beta.presence.activitygate",
	presenceActivity: "social.colibri.beta.presence.activity",
} as const;

export type Collection = (typeof COLLECTIONS)[keyof typeof COLLECTIONS];

export const LEGACY_COLLECTIONS = {
	actorData: "social.colibri.actor.data",
	category: "social.colibri.category",
	channel: "social.colibri.channel",
	community: "social.colibri.community",
	member: "social.colibri.member",
	membership: "social.colibri.membership",
	message: "social.colibri.message",
	moderation: "social.colibri.moderation",
	read: "social.colibri.channel.read",
	role: "social.colibri.role",
} as const;

export type LegacyCollection = (typeof LEGACY_COLLECTIONS)[keyof typeof LEGACY_COLLECTIONS];

export const LEGACY_CHANNEL_TYPES = {
	text: "social.colibri.channel.text",
	voice: "social.colibri.channel.voice",
} as const;

export const SELF = "self";

export const LABEL_VALUES = {
	hidden: "hidden",
	spoiler: "spoiler",
	embedsSuppressed: "embeds-suppressed",
	moved: "moved",
} as const;

export type LabelValue = (typeof LABEL_VALUES)[keyof typeof LABEL_VALUES];

export const SPACE_URI_PREFIX = "at:space/";

const LEGACY_SPACE_URI = /^at:\/\/([^/]+)\/space\/(.*)$/;

export const spaceUri = (authority: string, spaceType: string, skey: string) => {
	return `${SPACE_URI_PREFIX}${authority}/${spaceType}/${skey}`;
};

export const canonicalSpaceUri = (uri: string): string => {
	const legacy = LEGACY_SPACE_URI.exec(uri);

	return legacy ? `${SPACE_URI_PREFIX}${legacy[1]}/${legacy[2]}` : uri;
};

export type CommunitySpaces = {
	profile: string;
	configuration: string;
	members: string;
	moderation: string;
};

export const communitySpaces = (community: string): CommunitySpaces => {
	return {
		profile: spaceUri(community, SPACE_TYPES.communityProfile, SELF),
		configuration: spaceUri(community, SPACE_TYPES.communityConfiguration, SELF),
		members: spaceUri(community, SPACE_TYPES.communityMembers, SELF),
		moderation: spaceUri(community, SPACE_TYPES.communityModeration, SELF),
	};
};

export const preferencesSpace = (actor: string) => {
	return spaceUri(actor, SPACE_TYPES.actorPreferences, SELF);
};

export const channelSpace = (community: string, type: ChannelSpaceType, skey: string) => {
	return spaceUri(community, type, skey);
};

export const threadSpace = (community: string, skey: string) => {
	return spaceUri(community, SPACE_TYPES.channelThread, skey);
};

export const canonicalSpaceUris = <T>(value: T): T => {
	if (typeof value === "string") return canonicalSpaceUri(value) as T;
	if (Array.isArray(value)) return value.map((item) => canonicalSpaceUris(item)) as T;
	if (typeof value !== "object" || value === null) return value;

	const prototype = Object.getPrototypeOf(value);

	if (prototype !== Object.prototype && prototype !== null) return value;

	return Object.fromEntries(
		Object.entries(value).map(([key, item]) => [key, canonicalSpaceUris(item)]),
	) as T;
};

export const spaceTypeOf = (uri: string): string | undefined => {
	const canonical = canonicalSpaceUri(uri);

	if (!canonical.startsWith(SPACE_URI_PREFIX)) return undefined;

	return canonical.slice(SPACE_URI_PREFIX.length).split("/")[1];
};
