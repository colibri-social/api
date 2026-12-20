import type {
	BridgeBackfillState,
	BridgeHistoryLimit,
	BridgeRoomAccess,
	Queryable,
	Schema,
} from "@colibri-social/appview-db";
import type { Permission } from "@colibri-social/lexicons";
import type { CategoryScope, RoleState } from "../authz.js";
import type { CommunityLoader } from "../loader.js";
import type { BlobRef, CommunityWriter } from "../writes.js";

export type BridgeFailure =
	| "communityNotFound"
	| "registrationNotFound"
	| "forbidden"
	| "disabled"
	| "channelNotLinked"
	| "channelNotFound"
	| "pairingNotFound"
	| "alreadyRegistered"
	| "recordNotFound"
	| "notBridged"
	| "alreadyReacted"
	| "threadNotFound"
	| "messageNotFound"
	| "moderationMirrorOff"
	| "backfillNotRequested"
	| "outsideBackfillRange"
	| "blobNotFound"
	| "rateLimited";

export class BridgeError extends Error {
	constructor(
		readonly failure: BridgeFailure,
		message: string,
		readonly retryAfterSeconds: number | null = null,
	) {
		super(message);
		this.name = "BridgeError";
	}
}

export type BridgeRegistration = Schema["bridgeRegistrations"]["$inferSelect"];
export type BridgePairing = Schema["bridgePairings"]["$inferSelect"];
export type BridgeRemoteRoom = Schema["bridgeRemoteRooms"]["$inferSelect"];
export type BridgeBackfill = Schema["bridgeBackfills"]["$inferSelect"];

export type BridgeChannel = {
	row: Schema["channels"]["$inferSelect"];
	category: CategoryScope | null;
	roles: RoleState[];
	open: boolean;
};

export type BridgeMember = {
	did: string;
	member: boolean;
	owner: boolean;
	roles: RoleState[];
	permissions: Permission[];
};

export type RemoteSpace = {
	platform: string;
	remoteSpace: string;
	remoteSpaceName: string;
};

export type RemoteAuthor = {
	id: string;
	name: string;
	avatar?: BlobRef;
};

export type RemoteRoomInput = {
	id: string;
	name: string;
	kind?: string;
	parent?: string;
	access?: BridgeRoomAccess;
};

export type RegistrationKey = {
	community: string;
	registration: string;
};

export type BridgedMessageInput = RegistrationKey & {
	channel: string;
	author: RemoteAuthor;
	text: string;
	facets?: unknown[];
	parent?: { did: string; rkey: string };
	parentUri?: string;
	attachments?: unknown[];
	forward?: Record<string, unknown>;
	remoteMessage?: string;
	createdAt?: string;
};

export type ImportedMessageInput = {
	author: RemoteAuthor;
	text: string;
	facets?: unknown[];
	parent?: { did: string; rkey: string };
	parentUri?: string;
	attachments?: unknown[];
	forward?: Record<string, unknown>;
	remoteMessage: string;
	createdAt: string;
};

export type BridgedWrite = {
	rkey: string;
	avatarDropped?: true;
};

export type BridgedImportResult = BridgedWrite & {
	remoteMessage: string;
};

export type BridgedImportInput = RegistrationKey & {
	channel: string;
	messages: ImportedMessageInput[];
};

export type BackfillReportInput = RegistrationKey & {
	channel: string;
	requestedAt: string;
	state: BridgeBackfillState;
	imported: number;
	from: string;
	until: string;
	reached?: string;
	failure?: BridgeRoomAccess;
	limit?: BridgeHistoryLimit;
};

export type BridgedEditInput = RegistrationKey & {
	channel: string;
	rkey: string;
	text: string;
	facets?: unknown[];
};

export type BridgedReactionInput = RegistrationKey & {
	channel: string;
	author: RemoteAuthor;
	target: { did: string; rkey: string };
	uri?: string;
	emoji: string;
};

export type BridgedRecordKey = RegistrationKey & {
	channel: string;
	rkey: string;
};

export type AvatarReplacement = RegistrationKey & {
	remoteId: string;
	avatar?: BlobRef;
};

export type AvatarReplaced = {
	messages: { space: string; rkey: string }[];
	threads: string[];
};

export type BridgedHideInput = RegistrationKey & {
	channel: string;
	subject: { did: string; rkey: string };
};

export type RateLimit = {
	capacity: number;
	refillPerSecond: number;
};

export type BridgesDeps = {
	db: Queryable;
	tables: Schema;
	loader: CommunityLoader;
	writer: CommunityWriter;
	now?: () => Date;
	pairingTtlSeconds?: number;
	maxPendingPairings?: number;
	rateLimit?: RateLimit;
	importRateLimit?: RateLimit;
	keyedImportRateLimit?: RateLimit;
	hasRateLimitKey?: (community: string) => Promise<boolean>;
	blobRateLimit?: RateLimit;
};
