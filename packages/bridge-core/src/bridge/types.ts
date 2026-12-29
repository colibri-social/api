import type {
	AttachmentInput,
	ColibriClient,
	ImportedMessageInput,
	RegistrationRef,
	RegistrationView,
} from "../client.js";
import type {
	BridgeLogger,
	BridgeMetrics,
	Connector,
	DroppedAttachment,
	HistoryConnector,
	HistoryMessage,
	LinkedRoom,
	PlatformHealth,
} from "../connector.js";
import type { EventStream, EventStreamOptions } from "../events.js";
import type { BackfillProgress, BridgeStore } from "../store.js";

export type HistoryCapOptions = {
	tiers?: number[];
	members?: number;
	memberDays?: number;
	messages?: number;
};

export type BridgeOptions = {
	client: ColibriClient;
	connector: Connector;
	store?: BridgeStore;
	log?: BridgeLogger;
	metrics?: BridgeMetrics;
	maxAttachmentBytes?: number;
	maxRetries?: number;
	createEventStream?: (
		options: EventStreamOptions,
	) => Pick<EventStream, "start" | "stop" | "setChannels">;
	sleep?: (ms: number) => Promise<void>;
	backfillBatchSize?: number;
	backfillReportIntervalMs?: number;
	backfillQueuedReportIntervalMs?: number;
	maxConcurrentBackfills?: number;
	historyCap?: HistoryCapOptions;
};

export type BridgeHealth = {
	streamConnected: boolean;
	registrations: number;
	enabledRegistrations: number;
	linkedChannels: number;
	backfillsActive: number;
	backfillsWaiting: number;
	pendingEvents: number;
	platform?: PlatformHealth;
};

export type OpenChannel = RegistrationRef & { mirrorModeration: boolean };

export type OpenTarget = OpenChannel & { channel: string; thread?: string };

export type OpenSnapshot = Map<string, RegistrationRef & { channels: string[] }>;

export type AttachmentResult = {
	attachments: AttachmentInput[];
	dropped: DroppedAttachment[];
};

export type MemberRef = RegistrationRef & { did: string; channel: string };

export type Portal = LinkedRoom & {
	key: string;
	remoteSpace: string;
	platform: string;
	mirrorModeration: boolean;
	links: RegistrationView["links"];
	parentChannel: string;
	remoteThread?: string;
	backfill?: { since?: string; requestedAt: string };
};

export type OutboundSource = "live" | "update" | "backlog";

export type BackfillJob = {
	connector: HistoryConnector;
	parent: Portal;
	key: string;
	since?: string;
	until: string;
	progress: BackfillProgress;
	reportedAt: number;
};

export type InboundMessage = Pick<
	HistoryMessage,
	"id" | "author" | "markdown" | "replyTo" | "attachments" | "forward"
>;

export type PreparedMessage = Omit<ImportedMessageInput, "remoteMessage" | "createdAt">;
