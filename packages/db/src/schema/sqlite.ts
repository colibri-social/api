import {
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";

const timestamp = (name: string) => {
	return text(name);
};

const json = <T>(name: string) => {
	return text(name, { mode: "json" }).$type<T>();
};

const flag = (name: string) => {
	return integer(name, { mode: "boolean" });
};

export type SpaceRepoState = "pending" | "active" | "diverged" | "error" | "gone";
export type PolyfillHostMode = "polyfill" | "migrating" | "native";
export type RoleChannelOverride = { channel: string; allow: string[]; deny: string[] };

export type PermissionOverride = {
	role?: string;
	member?: string;
	allow: string[];
	deny: string[];
};

export type RoleBadge =
	| { kind: "icon"; icon: string; color?: string }
	| { kind: "image"; cid: string; mimeType: string; size: number }
	| { kind: "emoji"; emoji: string }
	| { kind: "customEmoji"; uri: string; cid?: string };

export type ModerationAction = "ban" | "unban" | "kick";
export type NotificationKind = "mention" | "reply" | "message";
export type NotificationLevel = "all" | "mentionsAndReplies" | "nothing";
export type OnlineState = "online" | "away" | "dnd" | "offline";
export type ActivityKind = "listening" | "playing" | "streaming";
export type ListeningSource = "all" | "teal.fm" | "rocksky.app" | "atradio.fm";
export type PushProvider = "webpush" | "fcm" | "apns";
export type PushPlatform = "web" | "ios" | "android" | "macos";
export type PushEnvironment = "sandbox" | "production";
export type CredentialSource = "provisioned" | "registered" | "oauth";
export type HostAuthorizationIntent = "adopt" | "reconnect";
export type NodeRole = "main" | "failover" | "api" | "live" | "voice";
export type NodeState = "joining" | "active" | "draining" | "maintenance" | "retired" | "down";
export type WriteMode = "normal" | "queued" | "readOnly";
export type HostAuthorizationStatus = "pending" | "signedIn" | "done" | "failed";

export type HostAuthorizationInput = {
	name?: string;
	description?: string;
	requiresApprovalToJoin?: boolean;
	returnTo?: string;
};

export type BridgeBackfillRequest = { since?: string; requestedAt: string };

export type BridgeLink = {
	channel: string;
	remoteRoom: string;
	remoteName: string;
	backfill?: BridgeBackfillRequest;
};

export type BridgeBackfillState = "queued" | "running" | "done" | "failed";

export type BridgeRoomAccess = "noAccess" | "noHistory";

export type BridgeHistoryLimit = "members" | "messages";

export type ReactionEmojiRef = { uri: string; cid?: string };

export type BridgedAttribution = {
	registration: string;
	platform: string;
	remoteId: string;
	name: string;
	avatar?: unknown;
	remoteMessage?: string;
	imported?: boolean;
};

export type GifFavorite = {
	id: string;
	url: string;
	previewUrl: string;
	width: number;
	height: number;
	title?: string;
	videoUrl?: string;
	mimeType?: string;
};

export type StoredControls = {
	swipeLeftAction?: string;
	doubleTapEnabled?: boolean;
	doubleTapAction?: string;
	doubleTapReactionEmoji?: string;
	doubleTapReactionCustomEmoji?: string;
};

export type StoredVoiceView = {
	confirmJoin?: boolean;
	showNonVideoParticipants?: boolean;
	showOwnCamera?: boolean;
};

export type StoredSoundVolumes = {
	ping?: number;
	presence?: number;
	mic?: number;
	video?: number;
};

export type ClientPreferences = {
	controls?: StoredControls;
	theme?: string;
	messagePreviews?: boolean;
	linkEmbedsByDefault?: boolean;
	reduceMotion?: string;
	timeFormat?: string;
	dateFormat?: string;
	gifLoopLimit?: number;
	autoplayGifs?: boolean;
	soundVolume?: number;
	soundVolumes?: StoredSoundVolumes;
	warnOnExternalLinks?: boolean;
	quietLargeSpaces?: boolean;
	blueskyClient?: string;
	customBlueskyClientBase?: string;
	errorReports?: boolean;
	developerMode?: boolean;
	recordExplorer?: string;
	hideModeratedMessages?: boolean;
	inboxPresentation?: string;
	voiceView?: StoredVoiceView;
	experiments?: string[];
	dismissedLegacyCommunities?: string[];
};

export type EmojiUse = { emoji: string; count: number; lastUsed: string };

export type ComposerState = {
	emojiUsage?: EmojiUse[];
	skinTone?: number;
	recentGifs?: GifFavorite[];
};

export const spaces = sqliteTable(
	"spaces",
	{
		uri: text("uri").primaryKey(),
		authority: text("authority").notNull(),
		spaceType: text("space_type").notNull(),
		skey: text("skey").notNull(),
		community: text("community"),
		host: text("host").notNull(),
		createdAt: timestamp("created_at").notNull(),
	},
	(t) => [
		index("spaces_community_idx").on(t.community),
		index("spaces_type_idx").on(t.spaceType),
		index("spaces_authority_type_idx").on(t.authority, t.spaceType),
	],
);

export const spaceRepos = sqliteTable(
	"space_repos",
	{
		space: text("space").notNull(),
		author: text("author").notNull(),
		appliedRev: text("applied_rev"),
		setHashBase64: text("set_hash_base64"),
		remoteCommitHash: text("remote_commit_hash"),
		state: text("state").notNull().$type<SpaceRepoState>().default("pending"),
		error: text("error"),
		consecutiveFailures: integer("consecutive_failures").notNull().default(0),
		retryAfter: timestamp("retry_after"),
		syncedAt: timestamp("synced_at"),
		host: text("host"),
	},
	(t) => [
		primaryKey({ columns: [t.space, t.author] }),
		index("space_repos_state_idx").on(t.state, t.retryAfter),
	],
);

export const records = sqliteTable(
	"records",
	{
		space: text("space").notNull(),
		author: text("author").notNull(),
		collection: text("collection").notNull(),
		rkey: text("rkey").notNull(),
		cid: text("cid").notNull(),
		value: json<Record<string, unknown>>("value").notNull(),
		indexedAt: timestamp("indexed_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.space, t.author, t.collection, t.rkey] }),
		index("records_collection_idx").on(t.space, t.collection),
	],
);

export const refusedWrites = sqliteTable(
	"refused_writes",
	{
		space: text("space").notNull(),
		author: text("author").notNull(),
		collection: text("collection").notNull(),
		rkey: text("rkey").notNull(),
		reason: text("reason").notNull(),
		refusedAt: timestamp("refused_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.space, t.author, t.collection, t.rkey] })],
);

export const polyfillActors = sqliteTable("polyfill_actors", {
	did: text("did").primaryKey(),
	mode: text("mode").notNull().$type<PolyfillHostMode>(),
	pds: text("pds"),
	pdsSupportsSpaces: flag("pds_supports_spaces").notNull().default(false),
	checkedAt: timestamp("checked_at").notNull(),
});

export const polyfillRepos = sqliteTable(
	"polyfill_repos",
	{
		space: text("space").notNull(),
		author: text("author").notNull(),
		mode: text("mode").notNull().$type<PolyfillHostMode>(),
		rev: text("rev"),
		setHash: text("set_hash"),
		migratedRev: text("migrated_rev"),
		updatedAt: timestamp("updated_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.space, t.author] }),
		index("polyfill_repos_author_idx").on(t.author, t.mode),
	],
);

export const polyfillPdsSupport = sqliteTable("polyfill_pds_support", {
	pdsEndpoint: text("pds_endpoint").primaryKey(),
	supported: flag("supported").notNull(),
	checkedAt: timestamp("checked_at").notNull(),
});

export const parkedRepoHosts = sqliteTable("parked_repo_hosts", {
	host: text("host").primaryKey(),
	reason: text("reason").notNull(),
	lastError: text("last_error"),
	parkedAt: timestamp("parked_at").notNull(),
});

export const blockedHosts = sqliteTable("blocked_hosts", {
	host: text("host").primaryKey(),
	source: text("source").notNull(),
	labeledAt: timestamp("labeled_at").notNull(),
	expiresAt: timestamp("expires_at"),
	unblockedAt: timestamp("unblocked_at"),
	purgedAt: timestamp("purged_at"),
});

export const polyfillBlobs = sqliteTable(
	"polyfill_blobs",
	{
		cid: text("cid").notNull(),
		author: text("author").notNull(),
		mime: text("mime").notNull(),
		size: integer("size").notNull(),
		s3Key: text("s3_key").notNull(),
		createdAt: timestamp("created_at").notNull(),
		referencedAt: timestamp("referenced_at"),
	},
	(t) => [
		primaryKey({ columns: [t.author, t.cid] }),
		index("polyfill_blobs_unreferenced_idx").on(t.referencedAt, t.createdAt),
	],
);

export const spaceCredentials = sqliteTable("space_credentials", {
	space: text("space").primaryKey(),
	credential: text("credential").notNull(),
	keyDid: text("key_did").notNull(),
	privateKey: text("private_key").notNull(),
	expiresAt: timestamp("expires_at").notNull(),
});

export const notifyRegistrations = sqliteTable("notify_registrations", {
	space: text("space").primaryKey(),
	token: text("token").notNull(),
	expiresAt: timestamp("expires_at"),
});

export const communities = sqliteTable(
	"communities",
	{
		did: text("did").primaryKey(),
		handle: text("handle"),
		name: text("name").notNull(),
		description: text("description"),
		managingApp: text("managing_app"),
		hostRecordApp: text("host_record_app"),
		pictureCid: text("picture_cid"),
		bannerCid: text("banner_cid"),
		requiresApproval: flag("requires_approval").notNull().default(false),
		linkEmbeds: flag("link_embeds").notNull().default(true),
		overrideUserNameColors: flag("override_user_name_colors").notNull().default(false),
		hideOwnerBadge: flag("hide_owner_badge").notNull().default(false),
		customEmoji: text("custom_emoji").notNull().default("all"),
		handleChip: text("handle_chip").notNull().default("owner"),
		labelers: json<string[]>("labelers")
			.notNull()
			.$defaultFn(() => []),
		migratedFrom: text("migrated_from"),
		profileSpace: text("profile_space").notNull(),
		configSpace: text("config_space").notNull(),
		membersSpace: text("members_space").notNull(),
		moderationSpace: text("moderation_space").notNull(),
		indexedAt: timestamp("indexed_at").notNull(),
	},
	(t) => [uniqueIndex("communities_handle_idx").on(t.handle)],
);

export const categories = sqliteTable(
	"categories",
	{
		community: text("community").notNull(),
		rkey: text("rkey").notNull(),
		name: text("name").notNull(),
		channelOrder: json<string[]>("channel_order")
			.notNull()
			.$defaultFn(() => []),
		position: integer("position").notNull().default(0),
		ownerOnly: flag("owner_only").notNull().default(false),
		allowedRoles: json<string[]>("allowed_roles"),
		allowedMembers: json<string[]>("allowed_members"),
		visibleToRoles: json<string[]>("visible_to_roles"),
		visibleToMembers: json<string[]>("visible_to_members"),
		permissionOverrides: json<PermissionOverride[]>("permission_overrides"),
	},
	(t) => [primaryKey({ columns: [t.community, t.rkey] })],
);

export const channels = sqliteTable(
	"channels",
	{
		space: text("space").primaryKey(),
		community: text("community").notNull(),
		spaceType: text("space_type").notNull(),
		skey: text("skey").notNull(),
		name: text("name").notNull(),
		description: text("description"),
		category: text("category"),
		position: integer("position").notNull().default(0),
		ownerOnly: flag("owner_only").notNull().default(false),
		allowedRoles: json<string[]>("allowed_roles")
			.notNull()
			.$defaultFn(() => []),
		allowedMembers: json<string[]>("allowed_members")
			.notNull()
			.$defaultFn(() => []),
		visibleToRoles: json<string[]>("visible_to_roles")
			.notNull()
			.$defaultFn(() => []),
		visibleToMembers: json<string[]>("visible_to_members")
			.notNull()
			.$defaultFn(() => []),
		linkEmbeds: flag("link_embeds"),
		migratedFrom: text("migrated_from"),
		permissionOverrides: json<PermissionOverride[]>("permission_overrides"),
	},
	(t) => [index("channels_community_idx").on(t.community, t.category)],
);

export const roles = sqliteTable(
	"roles",
	{
		community: text("community").notNull(),
		rkey: text("rkey").notNull(),
		name: text("name").notNull(),
		color: text("color"),
		badge: json<RoleBadge>("badge"),
		permissions: json<string[]>("permissions")
			.notNull()
			.$defaultFn(() => []),
		position: integer("position").notNull().default(0),
		hoisted: flag("hoisted").notNull().default(false),
		mentionable: flag("mentionable").notNull().default(false),
		protected: flag("protected").notNull().default(false),
		isDefault: flag("is_default").notNull().default(false),
		channelOverrides: json<RoleChannelOverride[]>("channel_overrides")
			.notNull()
			.$defaultFn(() => []),
	},
	(t) => [
		primaryKey({ columns: [t.community, t.rkey] }),
		index("roles_position_idx").on(t.community, t.position),
	],
);

export const members = sqliteTable(
	"members",
	{
		community: text("community").notNull(),
		did: text("did").notNull(),
		roles: json<string[]>("roles")
			.notNull()
			.$defaultFn(() => []),
		joinedAt: timestamp("joined_at").notNull(),
		nickname: text("nickname"),
	},
	(t) => [primaryKey({ columns: [t.community, t.did] }), index("members_did_idx").on(t.did)],
);

export const messages = sqliteTable(
	"messages",
	{
		space: text("space").notNull(),
		author: text("author").notNull(),
		rkey: text("rkey").notNull(),
		placement: text("placement").notNull(),
		community: text("community").notNull(),
		text: text("text").notNull(),
		facets: json<unknown[]>("facets"),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at"),
		parentAuthor: text("parent_author"),
		parentRkey: text("parent_rkey"),
		attachments: json<unknown[]>("attachments"),
		forward: json<Record<string, unknown>>("forward"),
		suppressedEmbeds: json<string[]>("suppressed_embeds"),
		bridged: json<BridgedAttribution>("bridged"),
		fromLegacyRepo: flag("from_legacy_repo").notNull().default(false),
		indexedAt: timestamp("indexed_at").notNull(),
		rehydratedAt: timestamp("rehydrated_at"),
	},
	(t) => [
		primaryKey({ columns: [t.space, t.author, t.rkey] }),
		index("messages_channel_page_idx").on(t.space, t.rkey),
		index("messages_placement_idx").on(t.space, t.placement),
		index("messages_parent_idx").on(t.space, t.parentAuthor, t.parentRkey),
		index("messages_author_rkey_idx").on(t.author, t.rkey),
	],
);

export const messagePlacements = sqliteTable(
	"message_placements",
	{
		space: text("space").notNull(),
		placement: text("placement").notNull(),
		subjectAuthor: text("subject_author").notNull(),
		subjectRkey: text("subject_rkey").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.space, t.placement] }),
		index("message_placements_subject_idx").on(t.space, t.subjectAuthor, t.subjectRkey),
	],
);

export const reactions = sqliteTable(
	"reactions",
	{
		space: text("space").notNull(),
		author: text("author").notNull(),
		rkey: text("rkey").notNull(),
		targetAuthor: text("target_author").notNull(),
		targetRkey: text("target_rkey").notNull(),
		emoji: text("emoji").notNull(),
		bridgedFrom: text("bridged_from").notNull().default(""),
		bridged: json<BridgedAttribution>("bridged"),
		customEmoji: json<ReactionEmojiRef>("custom_emoji"),
	},
	(t) => [
		primaryKey({ columns: [t.space, t.author, t.rkey] }),
		index("reactions_target_idx").on(t.space, t.targetAuthor, t.targetRkey),
		index("reactions_author_rkey_idx").on(t.author, t.rkey),
		uniqueIndex("reactions_one_per_author_and_emoji_idx").on(
			t.space,
			t.targetAuthor,
			t.targetRkey,
			t.author,
			t.bridgedFrom,
			t.emoji,
		),
	],
);

export const labels = sqliteTable(
	"labels",
	{
		space: text("space").notNull(),
		src: text("src").notNull(),
		rkey: text("rkey").notNull(),
		subjectDid: text("subject_did").notNull(),
		subjectCollection: text("subject_collection").notNull(),
		subjectRkey: text("subject_rkey").notNull(),
		val: text("val").notNull(),
		scope: json<string[]>("scope"),
		negated: flag("negated").notNull().default(false),
		reason: text("reason"),
		destination: text("destination"),
		batch: text("batch"),
		createdAt: timestamp("created_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.space, t.src, t.rkey] }),
		index("labels_subject_idx").on(t.space, t.subjectDid, t.subjectRkey),
		index("labels_destination_idx").on(t.destination, t.batch),
	],
);

export const threads = sqliteTable(
	"threads",
	{
		space: text("space").primaryKey(),
		community: text("community").notNull(),
		channel: text("channel").notNull(),
		skey: text("skey").notNull(),
		name: text("name").notNull(),
		anchorSpace: text("anchor_space"),
		anchorAuthor: text("anchor_author"),
		anchorRkey: text("anchor_rkey"),
		anchorCid: text("anchor_cid"),
		createdBy: text("created_by").notNull(),
		createdAt: timestamp("created_at").notNull(),
		visibleToRoles: json<string[]>("visible_to_roles")
			.notNull()
			.$defaultFn(() => []),
		visibleToMembers: json<string[]>("visible_to_members")
			.notNull()
			.$defaultFn(() => []),
		closedAt: timestamp("closed_at"),
		locked: flag("locked").notNull().default(false),
		lockedAt: timestamp("locked_at"),
		lastActivityAt: timestamp("last_activity_at").notNull(),
		indexedAt: timestamp("indexed_at").notNull(),
	},
	(t) => [
		index("threads_channel_idx").on(t.community, t.channel),
		index("threads_activity_idx").on(t.community, t.lastActivityAt),
		index("threads_anchor_idx").on(t.anchorSpace, t.anchorAuthor, t.anchorRkey),
	],
);

export const threadFollows = sqliteTable(
	"thread_follows",
	{
		space: text("space").notNull(),
		did: text("did").notNull(),
		createdAt: timestamp("created_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.space, t.did] }), index("thread_follows_did_idx").on(t.did)],
);

export const moderationLog = sqliteTable(
	"moderation_log",
	{
		community: text("community").notNull(),
		rkey: text("rkey").notNull(),
		action: text("action").notNull().$type<ModerationAction>(),
		subject: text("subject").notNull(),
		reason: text("reason"),
		createdBy: text("created_by").notNull(),
		createdAt: timestamp("created_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.community, t.rkey] }),
		index("moderation_subject_idx").on(t.community, t.subject, t.createdAt),
	],
);

export const mutes = sqliteTable(
	"mutes",
	{
		did: text("did").notNull(),
		rkey: text("rkey").notNull(),
		subject: text("subject").notNull(),
		createdAt: timestamp("created_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.did, t.rkey] }),
		uniqueIndex("mutes_one_per_subject_idx").on(t.did, t.subject),
	],
);

export const blocks = sqliteTable(
	"blocks",
	{
		did: text("did").notNull(),
		rkey: text("rkey").notNull(),
		subject: text("subject").notNull(),
		createdAt: timestamp("created_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.did, t.rkey] }),
		uniqueIndex("blocks_one_per_subject_idx").on(t.did, t.subject),
	],
);

export const leftThreads = sqliteTable(
	"left_threads",
	{
		did: text("did").notNull(),
		space: text("space").notNull(),
		leftAt: timestamp("left_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.did, t.space] }), index("left_threads_space_idx").on(t.space)],
);

export const actorSettings = sqliteTable("actor_settings", {
	did: text("did").primaryKey(),
	notificationLevel: text("notification_level")
		.notNull()
		.$type<NotificationLevel>()
		.default("mentionsAndReplies"),
	communityOrder: json<string[]>("community_order")
		.notNull()
		.$defaultFn(() => []),
	emojiPackOrder: json<string[]>("emoji_pack_order").notNull().default([]),
	gifFavorites: json<GifFavorite[]>("gif_favorites")
		.notNull()
		.$defaultFn(() => []),
	shareActivity: flag("share_activity").notNull().default(false),
	listeningSource: text("listening_source").notNull().$type<ListeningSource>().default("all"),
	clientPreferences: json<ClientPreferences>("client_preferences").notNull().default({}),
	composerState: json<ComposerState>("composer_state").notNull().default({}),
});

export const spaceNotifications = sqliteTable(
	"space_notifications",
	{
		did: text("did").notNull(),
		community: text("community").notNull(),
		level: text("level").notNull().$type<NotificationLevel>(),
	},
	(t) => [
		primaryKey({ columns: [t.did, t.community] }),
		index("space_notifications_community_idx").on(t.community),
	],
);

export const spaceModerations = sqliteTable(
	"space_moderations",
	{
		did: text("did").notNull(),
		community: text("community").notNull(),
		hideModeratedMessages: flag("hide_moderated_messages").notNull(),
	},
	(t) => [primaryKey({ columns: [t.did, t.community] })],
);

export const remoteSpaces = sqliteTable(
	"remote_spaces",
	{
		did: text("did").notNull(),
		community: text("community").notNull(),
		managingApp: text("managing_app").notNull(),
		joinedAt: timestamp("joined_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.did, t.community] })],
);

export const federationDeliveries = sqliteTable(
	"federation_deliveries",
	{
		id: text("id").primaryKey(),
		target: text("target").notNull(),
		method: text("method").notNull(),
		recipient: text("recipient").notNull(),
		body: json<Record<string, unknown>>("body").notNull(),
		attempts: integer("attempts").notNull().default(0),
		nextAttemptAt: timestamp("next_attempt_at").notNull(),
		createdAt: timestamp("created_at").notNull(),
	},
	(t) => [index("federation_deliveries_due_idx").on(t.nextAttemptAt)],
);

export const readCursors = sqliteTable(
	"read_cursors",
	{
		did: text("did").notNull(),
		community: text("community").notNull(),
		channel: text("channel").notNull(),
		cursor: text("cursor").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.did, t.community, t.channel] }),
		index("read_cursors_did_idx").on(t.did),
	],
);

export const communityCredentials = sqliteTable("community_credentials", {
	community: text("community").primaryKey(),
	pdsEndpoint: text("pds_endpoint").notNull(),
	identifier: text("identifier").notNull(),
	passwordCiphertextBase64: text("password_ciphertext_base64"),
	passwordNonceBase64: text("password_nonce_base64"),
	source: text("source").notNull().$type<CredentialSource>(),
	connectedBy: text("connected_by"),
	needsReauthAt: timestamp("needs_reauth_at"),
	handedOverBy: text("handed_over_by"),
	handOverExpiresAt: timestamp("hand_over_expires_at"),
	createdAt: timestamp("created_at").notNull(),
});

export const hostOauthSessions = sqliteTable("host_oauth_sessions", {
	sub: text("sub").primaryKey(),
	ciphertextBase64: text("ciphertext_base64").notNull(),
	nonceBase64: text("nonce_base64").notNull(),
	updatedAt: timestamp("updated_at").notNull(),
});

export const hostOauthStates = sqliteTable("host_oauth_states", {
	key: text("key").primaryKey(),
	ciphertextBase64: text("ciphertext_base64").notNull(),
	nonceBase64: text("nonce_base64").notNull(),
	createdAt: timestamp("created_at").notNull(),
});

export const hostRateLimitKeys = sqliteTable("host_rate_limit_keys", {
	community: text("community").primaryKey(),
	pdsEndpoint: text("pds_endpoint").notNull(),
	keyCiphertextBase64: text("key_ciphertext_base64").notNull(),
	keyNonceBase64: text("key_nonce_base64").notNull(),
	setBy: text("set_by").notNull(),
	setAt: timestamp("set_at").notNull(),
	rejectedAt: timestamp("rejected_at"),
});

export const hostAuthorizations = sqliteTable(
	"host_authorizations",
	{
		id: text("id").primaryKey(),
		actor: text("actor").notNull(),
		intent: text("intent").notNull().$type<HostAuthorizationIntent>(),
		identifier: text("identifier").notNull(),
		community: text("community"),
		input: json<HostAuthorizationInput>("input"),
		status: text("status").notNull().$type<HostAuthorizationStatus>(),
		failure: text("failure"),
		result: text("result"),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at").notNull(),
	},
	(t) => [index("host_authorizations_actor_idx").on(t.actor)],
);

export const notifications = sqliteTable(
	"notifications",
	{
		id: text("id").primaryKey(),
		recipient: text("recipient").notNull(),
		kind: text("kind").notNull().$type<NotificationKind>(),
		community: text("community").notNull(),
		space: text("space").notNull(),
		author: text("author").notNull(),
		messageAuthor: text("message_author").notNull(),
		messageRkey: text("message_rkey").notNull(),
		messagePlacement: text("message_placement"),
		mentionRole: text("mention_role"),
		originAppview: text("origin_appview"),
		view: json<Record<string, unknown>>("view"),
		indexedAt: timestamp("indexed_at").notNull(),
		seenAt: timestamp("seen_at"),
	},
	(t) => [
		index("notifications_recipient_idx").on(t.recipient, t.indexedAt),
		index("notifications_unseen_idx").on(t.recipient, t.space, t.seenAt),
		index("notifications_message_idx").on(t.messageAuthor, t.messageRkey),
		uniqueIndex("notifications_one_per_message_idx").on(
			t.recipient,
			t.space,
			t.messageAuthor,
			t.messageRkey,
		),
	],
);

export const notifiedMessages = sqliteTable(
	"notified_messages",
	{
		space: text("space").notNull(),
		author: text("author").notNull(),
		rkey: text("rkey").notNull(),
		community: text("community").notNull(),
		indexedAt: timestamp("indexed_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.space, t.author, t.rkey] }),
		index("notified_messages_community_idx").on(t.community),
	],
);

export const messagePings = sqliteTable(
	"message_pings",
	{
		space: text("space").notNull(),
		messageAuthor: text("message_author").notNull(),
		messageRkey: text("message_rkey").notNull(),
		recipient: text("recipient").notNull(),
		community: text("community").notNull(),
		pingedAt: timestamp("pinged_at").notNull(),
	},
	(t) => [
		primaryKey({
			columns: [t.space, t.messageAuthor, t.messageRkey, t.recipient],
		}),
		index("message_pings_community_idx").on(t.community),
		index("message_pings_recipient_idx").on(t.recipient, t.space),
	],
);

export const notificationClears = sqliteTable("notification_clears", {
	did: text("did").primaryKey(),
	clearedAt: timestamp("cleared_at").notNull(),
});

export const pushSubscriptions = sqliteTable(
	"push_subscriptions",
	{
		id: text("id").primaryKey(),
		actor: text("actor").notNull(),
		provider: text("provider").notNull().$type<PushProvider>(),
		platform: text("platform").notNull().$type<PushPlatform>(),
		endpoint: text("endpoint"),
		p256dh: text("p256dh"),
		auth: text("auth"),
		token: text("token"),
		environment: text("environment").$type<PushEnvironment>(),
		createdAt: timestamp("created_at").notNull(),
	},
	(t) => [
		index("push_actor_idx").on(t.actor),
		uniqueIndex("push_endpoint_idx").on(t.provider, t.endpoint),
		uniqueIndex("push_token_idx").on(t.provider, t.token),
	],
);

export const invitations = sqliteTable(
	"invitations",
	{
		code: text("code").primaryKey(),
		community: text("community").notNull(),
		createdBy: text("created_by").notNull(),
		active: flag("active").notNull().default(true),
		uses: integer("uses").notNull().default(0),
		maxUses: integer("max_uses"),
		createdAt: timestamp("created_at").notNull(),
		expiresAt: timestamp("expires_at"),
		skipApproval: flag("skip_approval").notNull().default(false),
	},
	(t) => [index("invitations_community_idx").on(t.community)],
);

export const applications = sqliteTable(
	"applications",
	{
		community: text("community").notNull(),
		did: text("did").notNull(),
		invitation: text("invitation"),
		createdAt: timestamp("created_at").notNull(),
		dismissedAt: timestamp("dismissed_at"),
	},
	(t) => [
		primaryKey({ columns: [t.community, t.did] }),
		index("applications_pending_idx").on(t.community, t.dismissedAt),
	],
);

export const defaultCommunityGrants = sqliteTable(
	"default_community_grants",
	{
		community: text("community").notNull(),
		did: text("did").notNull(),
		grantedAt: timestamp("granted_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.community, t.did] })],
);

export const emojiItems = sqliteTable(
	"emoji_items",
	{
		owner: text("owner").notNull(),
		collection: text("collection").notNull(),
		rkey: text("rkey").notNull(),
		provider: text("provider").notNull(),
		uri: text("uri").notNull(),
		cid: text("cid"),
		name: text("name").notNull(),
		value: json<Record<string, unknown>>("value").notNull(),
		indexedAt: timestamp("indexed_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.owner, t.collection, t.rkey] }),
		index("emoji_items_owner_name_idx").on(t.owner, t.name),
	],
);

export const emojiPacks = sqliteTable(
	"emoji_packs",
	{
		owner: text("owner").notNull(),
		collection: text("collection").notNull(),
		rkey: text("rkey").notNull(),
		provider: text("provider").notNull(),
		uri: text("uri").notNull(),
		cid: text("cid"),
		value: json<Record<string, unknown>>("value").notNull(),
		indexedAt: timestamp("indexed_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.owner, t.collection, t.rkey] })],
);

export const emojiPackItems = sqliteTable(
	"emoji_pack_items",
	{
		owner: text("owner").notNull(),
		collection: text("collection").notNull(),
		rkey: text("rkey").notNull(),
		provider: text("provider").notNull(),
		pack: text("pack").notNull(),
		subject: text("subject").notNull(),
		createdAt: timestamp("created_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.owner, t.collection, t.rkey] }),
		index("emoji_pack_items_pack_idx").on(t.pack),
		index("emoji_pack_items_subject_idx").on(t.subject),
	],
);

export const emojiBackfills = sqliteTable("emoji_backfills", {
	owner: text("owner").primaryKey(),
	completedAt: timestamp("completed_at").notNull(),
});

export const emojiFollows = sqliteTable(
	"emoji_follows",
	{
		follower: text("follower").notNull(),
		rkey: text("rkey").notNull(),
		subject: text("subject").notNull(),
		subjectOwner: text("subject_owner").notNull(),
		createdAt: timestamp("created_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.follower, t.rkey] }),
		uniqueIndex("emoji_follows_one_per_subject_idx").on(t.follower, t.subject),
		index("emoji_follows_subject_owner_idx").on(t.subjectOwner),
	],
);

export const userPresence = sqliteTable("user_presence", {
	did: text("did").primaryKey(),
	derivedState: text("derived_state").notNull().$type<OnlineState>().default("offline"),
	requestedState: text("requested_state").$type<OnlineState>(),
	statusText: text("status_text"),
	statusEmoji: text("status_emoji"),
	statusCustomEmoji: json<ReactionEmojiRef>("status_custom_emoji"),
	statusExpiresAt: timestamp("status_expires_at"),
	statusShowWhileOffline: flag("status_show_while_offline").notNull().default(false),
	voiceChannel: text("voice_channel"),
	voiceMuted: flag("voice_muted"),
	voiceDeafened: flag("voice_deafened"),
	updatedAt: timestamp("updated_at").notNull(),
});

export const presenceConnections = sqliteTable(
	"presence_connections",
	{
		id: text("id").primaryKey(),
		did: text("did").notNull(),
		viewingChannel: text("viewing_channel"),
		activeUntil: timestamp("active_until"),
		seenAt: timestamp("seen_at").notNull(),
		nodeId: text("node_id"),
	},
	(t) => [
		index("presence_connections_did_idx").on(t.did),
		index("presence_connections_seen_at_idx").on(t.seenAt),
		index("presence_connections_node_idx").on(t.nodeId),
	],
);

export const actorActivity = sqliteTable(
	"actor_activity",
	{
		did: text("did").notNull(),
		kind: text("kind").notNull().$type<ActivityKind>(),
		title: text("title").notNull(),
		subtitle: text("subtitle"),
		detail: text("detail"),
		imageUrl: text("image_url"),
		linkUri: text("link_uri"),
		startedAt: timestamp("started_at"),
		endsAt: timestamp("ends_at"),
		source: text("source").notNull(),
		updatedAt: timestamp("updated_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.did, t.source] }),
		index("actor_activity_ends_at_idx").on(t.endsAt),
	],
);

export const identityCache = sqliteTable(
	"identity_cache",
	{
		did: text("did").primaryKey(),
		handle: text("handle"),
		handleVerified: flag("handle_verified"),
		pds: text("pds"),
		signingKey: text("signing_key"),
		fetchedAt: timestamp("fetched_at").notNull(),
	},
	(t) => [index("identity_handle_idx").on(t.handle)],
);

export const profileCache = sqliteTable("profile_cache", {
	did: text("did").primaryKey(),
	colibri: json<Record<string, unknown>>("colibri"),
	bsky: json<Record<string, unknown>>("bsky"),
	fetchedAt: timestamp("fetched_at").notNull(),
});

export const linkPreviews = sqliteTable("link_previews", {
	url: text("url").primaryKey(),
	embed: json<Record<string, unknown>>("embed").notNull(),
	fetchedAt: timestamp("fetched_at").notNull(),
});

export const federationPeers = sqliteTable("federation_peers", {
	did: text("did").primaryKey(),
	blocked: flag("blocked").notNull().default(false),
	note: text("note"),
	updatedAt: timestamp("updated_at").notNull(),
});

export const actorAppviews = sqliteTable("actor_appviews", {
	did: text("did").primaryKey(),
	appviews: json<string[]>("appviews").notNull(),
	fetchedAt: timestamp("fetched_at").notNull(),
});

export const spaceHosts = sqliteTable("space_hosts", {
	authority: text("authority").primaryKey(),
	managingApp: text("managing_app"),
	endpoint: text("endpoint"),
	fetchedAt: timestamp("fetched_at").notNull(),
});

export const serviceState = sqliteTable("service_state", {
	key: text("key").primaryKey(),
	value: text("value").notNull(),
	updatedAt: timestamp("updated_at").notNull(),
});

export const nodes = sqliteTable(
	"nodes",
	{
		id: text("id").primaryKey(),
		region: text("region").notNull(),
		roles: json<NodeRole[]>("roles").notNull(),
		location: text("location"),
		publicUrl: text("public_url").notNull(),
		tailnetUrl: text("tailnet_url").notNull(),
		announcedIp: text("announced_ip"),
		state: text("state").notNull().$type<NodeState>().default("joining"),
		version: text("version"),
		connections: integer("connections").notNull().default(0),
		activeCalls: integer("active_calls").notNull().default(0),
		drainDeadline: timestamp("drain_deadline"),
		secretHash: text("secret_hash"),
		registeredAt: timestamp("registered_at").notNull(),
		heartbeatAt: timestamp("heartbeat_at"),
		databaseHosts: json<string[]>("database_hosts"),
	},
	(t) => [index("nodes_state_idx").on(t.state, t.region)],
);

export const nodeJoinTokens = sqliteTable("node_join_tokens", {
	tokenHash: text("token_hash").primaryKey(),
	nodeId: text("node_id").notNull(),
	region: text("region").notNull(),
	roles: json<NodeRole[]>("roles").notNull(),
	location: text("location"),
	expiresAt: timestamp("expires_at").notNull(),
	usedAt: timestamp("used_at"),
});

export const clusterConfig = sqliteTable("cluster_config", {
	key: text("key").primaryKey(),
	ciphertext: text("ciphertext").notNull(),
	updatedAt: timestamp("updated_at").notNull(),
});

export const clusterState = sqliteTable("cluster_state", {
	id: text("id").primaryKey(),
	epoch: integer("epoch").notNull().default(1),
	mainNodeId: text("main_node_id"),
	writeMode: text("write_mode").notNull().$type<WriteMode>().default("normal"),
	rolloutPaused: flag("rollout_paused").notNull().default(false),
	networkParked: flag("network_parked").notNull().default(false),
	networkParkedNodes: json<string[]>("network_parked_nodes"),
	updatedAt: timestamp("updated_at").notNull(),
});

export const voiceCalls = sqliteTable(
	"voice_calls",
	{
		channel: text("channel").primaryKey(),
		nodeId: text("node_id").notNull(),
		startedAt: timestamp("started_at").notNull(),
	},
	(t) => [index("voice_calls_node_idx").on(t.nodeId)],
);

export const voiceModeration = sqliteTable(
	"voice_moderation",
	{
		community: text("community").notNull(),
		did: text("did").notNull(),
		serverMuted: flag("server_muted").notNull().default(false),
		serverDeafened: flag("server_deafened").notNull().default(false),
		updatedAt: timestamp("updated_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.community, t.did] })],
);

export const voiceMoveGrants = sqliteTable(
	"voice_move_grants",
	{
		did: text("did").notNull(),
		channel: text("channel").notNull(),
		grantedBy: text("granted_by").notNull(),
		createdAt: timestamp("created_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.did, t.channel] })],
);

export const voiceParticipants = sqliteTable(
	"voice_participants",
	{
		did: text("did").primaryKey(),
		channel: text("channel").notNull(),
		nodeId: text("node_id").notNull(),
		muted: flag("muted").notNull().default(false),
		deafened: flag("deafened").notNull().default(false),
		serverMuted: flag("server_muted").notNull().default(false),
		serverDeafened: flag("server_deafened").notNull().default(false),
		camera: flag("camera").notNull().default(false),
		screen: flag("screen").notNull().default(false),
		updatedAt: timestamp("updated_at").notNull(),
	},
	(t) => [
		index("voice_participants_channel_idx").on(t.channel),
		index("voice_participants_node_idx").on(t.nodeId),
	],
);

export const eventPayloads = sqliteTable(
	"event_payloads",
	{
		id: text("id").primaryKey(),
		payload: json<Record<string, unknown>>("payload").notNull(),
		createdAt: timestamp("created_at").notNull(),
	},
	(t) => [index("event_payloads_created_at_idx").on(t.createdAt)],
);

export const telemetryState = sqliteTable("telemetry_state", {
	id: text("id").primaryKey(),
	instanceId: text("instance_id").notNull(),
	noticeShownAt: timestamp("notice_shown_at"),
	lastSentAt: timestamp("last_sent_at"),
});

export const legacyRecords = sqliteTable(
	"legacy_records",
	{
		did: text("did").notNull(),
		collection: text("collection").notNull(),
		rkey: text("rkey").notNull(),
		value: json<Record<string, unknown>>("value").notNull(),
		indexedAt: timestamp("indexed_at").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.did, t.collection, t.rkey] }),
		index("legacy_collection_idx").on(t.collection),
	],
);

export const communityMigrations = sqliteTable(
	"community_migrations",
	{
		community: text("community").primaryKey(),
		target: text("target"),
		requestedBy: text("requested_by").notNull(),
		state: text("state").notNull(),
		step: text("step").notNull(),
		completedSteps: json<string[]>("completed_steps")
			.notNull()
			.$defaultFn(() => []),
		report: json<Record<string, unknown>>("report"),
		error: text("error"),
		startedAt: timestamp("started_at").notNull(),
		updatedAt: timestamp("updated_at").notNull(),
		finishedAt: timestamp("finished_at"),
	},
	(t) => [
		index("community_migrations_state_idx").on(t.state),
		index("community_migrations_target_idx").on(t.target),
	],
);

export const bridgeRegistrations = sqliteTable(
	"bridge_registrations",
	{
		community: text("community").notNull(),
		id: text("id").notNull(),
		bridge: text("bridge").notNull(),
		platform: text("platform").notNull(),
		remoteSpace: text("remote_space").notNull(),
		remoteSpaceName: text("remote_space_name").notNull(),
		links: json<BridgeLink[]>("links").notNull(),
		channels: json<string[]>("channels").notNull().default([]),
		enabled: flag("enabled").notNull().default(true),
		mirrorModeration: flag("mirror_moderation").notNull().default(false),
		createdBy: text("created_by").notNull(),
		createdAt: timestamp("created_at").notNull(),
		updatedAt: timestamp("updated_at"),
	},
	(t) => [
		primaryKey({ columns: [t.community, t.id] }),
		uniqueIndex("bridge_registrations_remote_space_idx").on(t.community, t.bridge, t.remoteSpace),
		index("bridge_registrations_bridge_idx").on(t.bridge),
	],
);

export const bridgePairings = sqliteTable(
	"bridge_pairings",
	{
		code: text("code").primaryKey(),
		bridge: text("bridge").notNull(),
		platform: text("platform").notNull(),
		remoteSpace: text("remote_space").notNull(),
		remoteSpaceName: text("remote_space_name").notNull(),
		createdAt: timestamp("created_at").notNull(),
		expiresAt: timestamp("expires_at").notNull(),
		redeemedAt: timestamp("redeemed_at"),
	},
	(t) => [index("bridge_pairings_bridge_idx").on(t.bridge)],
);

export const bridgeRemoteRooms = sqliteTable(
	"bridge_remote_rooms",
	{
		community: text("community").notNull(),
		registration: text("registration").notNull(),
		remoteRoom: text("remote_room").notNull(),
		name: text("name").notNull(),
		kind: text("kind"),
		parent: text("parent"),
		access: text("access").$type<BridgeRoomAccess>(),
		position: integer("position").notNull(),
		updatedAt: timestamp("updated_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.community, t.registration, t.remoteRoom] })],
);

export const bridgeBackfills = sqliteTable(
	"bridge_backfills",
	{
		community: text("community").notNull(),
		registration: text("registration").notNull(),
		channel: text("channel").notNull(),
		requestedAt: timestamp("requested_at").notNull(),
		state: text("state").notNull().$type<BridgeBackfillState>(),
		imported: integer("imported").notNull(),
		from: timestamp("from").notNull(),
		until: timestamp("until").notNull(),
		reached: timestamp("reached"),
		failure: text("failure").$type<BridgeRoomAccess>(),
		limit: text("limit").$type<BridgeHistoryLimit>(),
		updatedAt: timestamp("updated_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.community, t.registration, t.channel] })],
);

export const schema = {
	spaces,
	spaceRepos,
	records,
	refusedWrites,
	polyfillActors,
	polyfillRepos,
	polyfillPdsSupport,
	parkedRepoHosts,
	blockedHosts,
	polyfillBlobs,
	spaceCredentials,
	notifyRegistrations,
	communities,
	categories,
	channels,
	threads,
	threadFollows,
	roles,
	members,
	messages,
	messagePlacements,
	reactions,
	labels,
	moderationLog,
	mutes,
	blocks,
	leftThreads,
	actorSettings,
	spaceNotifications,
	spaceModerations,
	readCursors,
	communityCredentials,
	notifications,
	notifiedMessages,
	messagePings,
	notificationClears,
	pushSubscriptions,
	invitations,
	applications,
	defaultCommunityGrants,
	emojiItems,
	emojiPacks,
	emojiPackItems,
	emojiBackfills,
	emojiFollows,
	userPresence,
	presenceConnections,
	actorActivity,
	identityCache,
	profileCache,
	linkPreviews,
	federationPeers,
	actorAppviews,
	spaceHosts,
	remoteSpaces,
	federationDeliveries,
	serviceState,
	nodes,
	nodeJoinTokens,
	clusterConfig,
	clusterState,
	voiceCalls,
	voiceParticipants,
	voiceModeration,
	voiceMoveGrants,
	eventPayloads,
	telemetryState,
	legacyRecords,
	communityMigrations,
	hostOauthSessions,
	hostOauthStates,
	hostRateLimitKeys,
	hostAuthorizations,
	bridgeRegistrations,
	bridgePairings,
	bridgeRemoteRooms,
	bridgeBackfills,
};

export type Schema = typeof schema;
