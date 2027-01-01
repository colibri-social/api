import type { NodeRole } from "@colibri-social/appview-db";
import type { BlobBucketConfig } from "@colibri-social/blobs";
import {
	apnsConfigSchema,
	configuredProviders,
	type NotificationsConfig,
	type PushProviderName,
	parseApnsKey,
	parseFcmServiceAccountJson,
} from "@colibri-social/notifications";
import { z } from "zod";
import { DEVELOPMENT_ORIGINS, parseOrigins } from "./cors.js";
import { envFlag } from "./env-flag.js";
import { isLegacyJetstreamUrl, jetstreamEndpoint } from "./jetstream-url.js";
import {
	burstWindows,
	DEFAULT_MESSAGE_LIMITS,
	DEFAULT_REACTION_LIMITS,
} from "./rate-limit-config.js";

const BARE_IP_DID_WEB = /^did:web:(\d{1,3}\.){3}\d{1,3}(%3A\d+)?$/i;

const optionalString = z
	.string()
	.trim()
	.min(1)
	.optional()
	.or(z.literal("").transform(() => undefined));

const appviewDid = z
	.string()
	.startsWith("did:web:")
	.refine((value) => !BARE_IP_DID_WEB.test(value), {
		message:
			"a did:web host must be a name, not an IP address. A PDS refuses a bare IP as a service-auth audience. Use a hostname such as did:web:appview.example.com and keep listening on 127.0.0.1",
	});

const appviewDidAliases = z
	.string()
	.optional()
	.transform((value) => {
		return [
			...new Set(
				(value ?? "")
					.split(",")
					.map((did) => did.trim())
					.filter(Boolean),
			),
		];
	})
	.pipe(z.array(appviewDid));

const DEFAULT_LABELER_DID = "did:plc:hgxdb52zedcotcvqstj6eob4";

const labelerDid = z
	.string()
	.trim()
	.default(DEFAULT_LABELER_DID)
	.transform((value) => value || undefined)
	.pipe(z.string().startsWith("did:", "must be a DID").optional());

export const NODE_ROLES = [
	"main",
	"failover",
	"api",
	"live",
	"voice",
] as const satisfies readonly NodeRole[];

const DEFAULT_ROLES: NodeRole[] = ["main", "api", "live", "voice"];

const rolesList = z
	.string()
	.optional()
	.transform((value, context) => {
		if (value === undefined || value.trim() === "") {
			return DEFAULT_ROLES;
		}

		const roles = [
			...new Set(
				value
					.split(",")
					.map((role) => role.trim())
					.filter(Boolean),
			),
		];

		const unknown = roles.filter((role) => !NODE_ROLES.includes(role as NodeRole));

		if (unknown.length > 0) {
			context.addIssue({
				code: "custom",
				message: `unknown role ${unknown.join(", ")}, expected any of ${NODE_ROLES.join(", ")}`,
			});

			return z.NEVER;
		}

		return roles as NodeRole[];
	});

const optOut = z
	.string()
	.optional()
	.transform((value) => value !== undefined && value.trim() !== "" && value.trim() !== "0");

const boolish = (fallback: boolean) => {
	return z
		.string()
		.optional()
		.transform((value) => envFlag(value, fallback));
};

export const configSchema = z.object({
	NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
	PORT: z.coerce.number().int().min(1).max(65535).default(3000),
	HOST: z.string().default("0.0.0.0"),
	LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),

	APPVIEW_DID: appviewDid,
	APPVIEW_DID_ALIASES: appviewDidAliases,
	PUBLIC_URL: z.url(),
	CORS_ORIGINS: optionalString,
	SIGNING_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, "expected 64 hex characters"),
	CREDENTIAL_ENCRYPTION_KEY: z.string(),

	DATABASE_URL: z.string().default("file:./data/colibri.db"),
	DATABASE_AUTH_TOKEN: optionalString,
	DATABASE_MAX_CONNECTIONS: z.coerce.number().int().positive().default(20),
	DATABASE_WRITE_MAX_CONNECTIONS: z.coerce.number().int().positive().optional(),
	DATABASE_READ_URL: optionalString,
	DATABASE_READ_MAX_CONNECTIONS: z.coerce.number().int().positive().default(60),
	LOCAL_POSTGRES_URL: optionalString,
	FAILOVER_AFTER_SECONDS: z.coerce.number().int().positive().default(60),

	ROLES: rolesList,
	NODE_ID: optionalString,
	NODE_REGION: optionalString,
	MAIN_NODE_URL: z
		.url()
		.optional()
		.or(z.literal("").transform(() => undefined)),
	NODE_PUBLIC_URL: z
		.url()
		.optional()
		.or(z.literal("").transform(() => undefined)),
	NODE_TAILNET_URL: z
		.url()
		.optional()
		.or(z.literal("").transform(() => undefined)),
	CLUSTER_PORT: z.coerce.number().int().min(1).max(65535).default(3100),
	CLUSTER_JOIN_TOKEN: optionalString,
	NODE_SECRET_FILE: z.string().default("./data/node-secret"),
	NODE_IMAGE: z.string().trim().min(1).default("ghcr.io/colibri-social/api:stable"),
	ANSIBLE_DIR: z.string().default("deploy/ansible"),
	SSH_USER: z.string().trim().min(1).default("root"),
	SSH_KEY_FILE: z.string().default("/run/secrets/colibri_ssh_key"),
	TAILSCALE_AUTH_KEY: optionalString,
	POSTGRES_REPLICATION_PASSWORD: optionalString,
	REGISTRY_USER: optionalString,
	REGISTRY_TOKEN: optionalString,
	STACK_DIR: z.string().trim().min(1).default("/opt/colibri"),
	POSTGRES_IMAGE: z.string().trim().min(1).default("ghcr.io/colibri-social/postgres:18"),
	BACKUP_REPO_HOST: optionalString,
	BACKUP_REPO_PORT: z.coerce.number().int().min(1).max(65535).default(23),
	BACKUP_REPO_USER: optionalString,
	BACKUP_REPO_PATH: z.string().trim().min(1).default("/home/colibri"),
	BACKUP_CIPHER_PASS: optionalString,
	BACKUP_SSH_KEY_FILE: z.string().default("/run/secrets/backup_ssh_key"),
	UPDATE_POLL_MINUTES: z.coerce.number().nonnegative().default(15),
	CLOUDFLARE_API_TOKEN: optionalString,
	CLOUDFLARE_ACCOUNT_ID: optionalString,
	CLOUDFLARE_ZONE_ID: optionalString,
	CLOUDFLARE_LB_ID: optionalString,
	CLOUDFLARE_GEO_REGIONS: optionalString,
	PROMETHEUS_REMOTE_WRITE_URL: z
		.url()
		.optional()
		.or(z.literal("").transform(() => undefined)),
	GRAFANA_ADMIN_PASSWORD: optionalString,
	ALERT_WEBHOOK_URL: z
		.url()
		.optional()
		.or(z.literal("").transform(() => undefined)),
	PROMETHEUS_IMAGE: z.string().trim().min(1).default("prom/prometheus:v3.15.1"),
	GRAFANA_IMAGE: z.string().trim().min(1).default("grafana/grafana:13.2.5"),
	ALLOY_IMAGE: z.string().trim().min(1).default("grafana/alloy:v1.21.2"),
	LOKI_IMAGE: z.string().trim().min(1).default("grafana/loki:3.7.9"),
	KUMA_URL: z
		.url()
		.optional()
		.or(z.literal("").transform(() => undefined)),
	KUMA_USERNAME: optionalString,
	KUMA_PASSWORD: optionalString,
	KUMA_PUBLIC_URL: z
		.url()
		.optional()
		.or(z.literal("").transform(() => undefined)),
	KUMA_STATUS_SLUG: z.string().trim().min(1).default("colibri"),
	KUMA_IMAGE: z.string().trim().min(1).default("louislam/uptime-kuma:2.5.7-slim"),
	DRAIN_GRACE_MINUTES: z.coerce.number().nonnegative().default(120),
	WRITE_QUEUE_SECONDS: z.coerce.number().int().nonnegative().default(90),

	PDS_URL: z.url(),
	PDS_LOCAL_URL: z
		.url()
		.optional()
		.or(z.literal("").transform(() => undefined)),
	PDS_ORIGIN_HOST: optionalString,
	HOST_OAUTH_PRIVATE_KEY: optionalString,
	HOST_OAUTH_KEY_ID: z.string().trim().min(1).default("host-oauth-1"),
	HOST_OAUTH_RETURN_URL: z
		.url()
		.optional()
		.or(z.literal("").transform(() => undefined)),
	PDS_ADMIN_PASSWORD: optionalString,
	PDS_REQUIRES_INVITE: boolish(false),
	COMMUNITY_HANDLE_DOMAIN: z.string(),
	COMMUNITY_EMAIL_DOMAIN: optionalString,

	PLC_URL: z.url().default("https://plc.directory"),
	JETSTREAM_URL: z
		.url()
		.refine(
			(value) => !isLegacyJetstreamUrl(value),
			"points at the legacy Jetstream v1 /subscribe endpoint. Drop the path and use a v2 host such as wss://jetstream.us-west.bsky.network",
		)
		.default("wss://jetstream.us-west.bsky.network"),
	JETSTREAM_ENABLED: boolish(true),
	LABELER_DID: labelerDid,

	STALL_PROFILER: boolish(true),
	SYNC_THREAD: boolish(false),
	SYNC_THREAD_HEAP_MB: z.coerce.number().int().min(64).optional(),
	SYNC_WORKERS: z.coerce.number().int().positive().default(16),
	SYNC_MAX_CAR_BYTES: z.coerce
		.number()
		.int()
		.positive()
		.default(64 * 1024 * 1024),
	SYNC_WORKER_THREADS: z.coerce.number().int().nonnegative().default(0),
	SYNC_SWEEP_SECONDS: z.coerce.number().int().positive().default(300),
	SYNC_IDLE_AFTER_SECONDS: z.coerce
		.number()
		.int()
		.nonnegative()
		.default(30 * 60),
	SYNC_IDLE_SWEEP_SECONDS: z.coerce
		.number()
		.int()
		.positive()
		.default(60 * 60),
	THREAD_IDLE_SECONDS: z.coerce
		.number()
		.int()
		.positive()
		.default(7 * 24 * 60 * 60),
	SERVICE_AUTH_MAX_LIFETIME_SECONDS: z.coerce.number().int().positive().default(300),
	HANDLE_CACHE_TTL_SECONDS: z.coerce
		.number()
		.int()
		.positive()
		.default(24 * 60 * 60),
	HANDLE_NEGATIVE_CACHE_TTL_SECONDS: z.coerce
		.number()
		.int()
		.positive()
		.default(5 * 60),
	IDENTITY_CONCURRENCY: z.coerce.number().int().positive().default(12),
	PROFILE_FETCH_CONCURRENCY: z.coerce.number().int().positive().default(8),

	BLOB_CACHE_MAX_BYTES: z.coerce
		.number()
		.int()
		.positive()
		.default(256 * 1024 * 1024),
	BLOB_DISK_CACHE_DIR: z.string().default("./data/blob-cache"),
	BLOB_DISK_CACHE_MAX_BYTES: z.coerce
		.number()
		.int()
		.nonnegative()
		.default(10 * 1024 * 1024 * 1024),
	BLOB_DISK_ORIGINAL_MAX_BYTES: z.coerce
		.number()
		.int()
		.nonnegative()
		.default(4 * 1024 * 1024 * 1024),
	BLOB_RENDER_CONCURRENCY: z.coerce.number().int().positive().optional(),
	POLYFILL_S3_ENDPOINT: z
		.url()
		.optional()
		.or(z.literal("").transform(() => undefined)),
	POLYFILL_S3_CLUSTER_ENDPOINT: z
		.url()
		.optional()
		.or(z.literal("").transform(() => undefined)),
	POLYFILL_S3_REGION: z.string().trim().min(1).default("us-east-1"),
	POLYFILL_S3_BUCKET: optionalString,
	POLYFILL_S3_ACCESS_KEY_ID: optionalString,
	POLYFILL_S3_SECRET_ACCESS_KEY: optionalString,
	POLYFILL_S3_FORCE_PATH_STYLE: boolish(false),

	VAPID_PUBLIC_KEY: optionalString,
	VAPID_PRIVATE_KEY: optionalString,
	VAPID_SUBJECT: optionalString,
	FCM_SERVICE_ACCOUNT_JSON: optionalString,
	APNS_KEY: optionalString,
	APNS_KEY_ID: optionalString,
	APNS_TEAM_ID: optionalString,
	APNS_TOPIC: optionalString,
	PUSH_ACTION_SECRET: z
		.string()
		.trim()
		.min(32, "expected at least 32 characters, generate one with: openssl rand -base64 32")
		.optional()
		.or(z.literal("").transform(() => undefined)),
	KLIPY_API_KEY: optionalString,
	VIDEO_ARTWORK_ENABLED: boolish(false),

	FEDERATION_ENABLED: boolish(true),
	FEDERATION_PEER_RATE: z.coerce.number().positive().default(20),
	FEDERATION_PEER_BURST: z.coerce.number().int().positive().default(200),

	BRIDGE_IMPORT_RATE: z.coerce.number().positive().default(5),
	BRIDGE_IMPORT_BURST: z.coerce.number().int().positive().default(250),
	BRIDGE_IMPORT_RATE_WITH_KEY: z.coerce.number().positive().default(25),
	BRIDGE_IMPORT_BURST_WITH_KEY: z.coerce.number().int().positive().default(1000),

	RATE_LIMIT_MESSAGES: burstWindows(DEFAULT_MESSAGE_LIMITS),
	RATE_LIMIT_REACTIONS: burstWindows(DEFAULT_REACTION_LIMITS),
	RATE_LIMIT_REQUESTS: z.coerce.number().int().positive().default(3000),
	RATE_LIMIT_WRITES: z.coerce.number().int().positive().default(300),
	RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),

	VOICE_ENABLED: boolish(true),
	SFU_WORKER_COUNT: z.coerce.number().int().positive().optional(),
	SFU_LISTEN_IP: z.string().default("0.0.0.0"),
	SFU_ANNOUNCED_IP: optionalString,
	SFU_ICE_SERVERS: optionalString,
	SFU_RTC_PORT: z.coerce.number().int().min(1).max(65535).default(40000),
	SFU_INITIAL_OUTGOING_BITRATE: z.coerce.number().int().positive().default(3_500_000),
	SFU_PARTICIPANTS_PER_WORKER: z.coerce.number().int().positive().default(20),
	VOICE_MIGRATION_NOTICE_SECONDS: z.coerce.number().int().min(0).default(60),
	TURN_KEY_ID: optionalString,
	TURN_KEY_API_TOKEN: optionalString,

	APPVIEW_FLAVOR: z.string().trim().min(1).default("vanilla"),
	DEFAULT_COMMUNITY_DID: z
		.string()
		.trim()
		.regex(/^did:[a-z]+:[a-zA-Z0-9._:%-]+$/, "expected a DID such as did:plc:...")
		.optional()
		.or(z.literal("").transform(() => undefined)),

	SENTRY_DSN: optionalString,
	SENTRY_TRACING: boolish(false),
	SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0.1),
	METRICS_HOST: z.string().trim().min(1).default("127.0.0.1"),
	METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(9464),
	COLIBRI_TELEMETRY_URL: z.url().default("https://telemetry.colibri.social/v1/heartbeat"),

	COLIBRI_TELEMETRY_DISABLED: optOut,
	DO_NOT_TRACK: optOut,
});

export type RawConfig = z.infer<typeof configSchema>;

export type Config = RawConfig & {
	canProvisionCommunities: boolean;
	pushProviders: PushProviderName[];
	notifications: NotificationsConfig;
	gifsEnabled: boolean;
	corsOrigins: string[];
	appviewDids: string[];
	telemetryEnabled: boolean;
	polyfillBucket: BlobBucketConfig | null;
};

export class ConfigError extends Error {
	constructor(readonly issues: string[]) {
		super(`invalid configuration:\n${issues.map((issue) => `  ${issue}`).join("\n")}`);
		this.name = "ConfigError";
	}
}

const POLYFILL_BUCKET_KEYS = [
	"POLYFILL_S3_BUCKET",
	"POLYFILL_S3_ACCESS_KEY_ID",
	"POLYFILL_S3_SECRET_ACCESS_KEY",
] as const;

const POLYFILL_SETTINGS = {
	POLYFILL_S3_ENDPOINT: true,
	POLYFILL_S3_CLUSTER_ENDPOINT: true,
	POLYFILL_S3_REGION: true,
	POLYFILL_S3_BUCKET: true,
	POLYFILL_S3_ACCESS_KEY_ID: true,
	POLYFILL_S3_SECRET_ACCESS_KEY: true,
	POLYFILL_S3_FORCE_PATH_STYLE: true,
} as const;

type PolyfillSettings = Pick<RawConfig, keyof typeof POLYFILL_SETTINGS>;

const polyfillBucketOf = (
	raw: PolyfillSettings,
	endpoint: string | undefined,
): BlobBucketConfig | null => {
	const missing = POLYFILL_BUCKET_KEYS.filter((key) => !raw[key]);

	if (missing.length === POLYFILL_BUCKET_KEYS.length) {
		return null;
	}

	if (missing.length > 0) {
		throw new ConfigError(
			missing.map((key) => `${key}: required once any POLYFILL_S3_* bucket setting is set`),
		);
	}

	return {
		region: raw.POLYFILL_S3_REGION,
		bucket: raw.POLYFILL_S3_BUCKET as string,
		accessKeyId: raw.POLYFILL_S3_ACCESS_KEY_ID as string,
		secretAccessKey: raw.POLYFILL_S3_SECRET_ACCESS_KEY as string,
		forcePathStyle: raw.POLYFILL_S3_FORCE_PATH_STYLE,
		...(endpoint ? { endpoint } : {}),
	};
};

const nodePolyfillBucket = (
	raw: PolyfillSettings & Pick<RawConfig, "ROLES">,
): BlobBucketConfig | null => {
	if (raw.ROLES.includes("main")) {
		return polyfillBucketOf(raw, raw.POLYFILL_S3_ENDPOINT);
	}

	const endpoint = raw.POLYFILL_S3_CLUSTER_ENDPOINT ?? raw.POLYFILL_S3_ENDPOINT;
	const bucket = polyfillBucketOf(raw, endpoint);

	return endpoint ? bucket : null;
};

export const readPolyfillBucket = (
	env: Record<string, string | undefined>,
): BlobBucketConfig | null => {
	const parsed = configSchema.pick(POLYFILL_SETTINGS).safeParse(env);

	if (!parsed.success) {
		throw new ConfigError(
			parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
		);
	}

	return polyfillBucketOf(
		parsed.data,
		parsed.data.POLYFILL_S3_ENDPOINT ?? parsed.data.POLYFILL_S3_CLUSTER_ENDPOINT,
	);
};

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
	const parsed = configSchema.safeParse(env);

	if (!parsed.success) {
		throw new ConfigError(
			parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
		);
	}

	const raw = parsed.data;

	if (raw.SYNC_THREAD && !raw.DATABASE_URL.startsWith("postgres")) {
		throw new ConfigError(["SYNC_THREAD: needs a Postgres DATABASE_URL"]);
	}

	const notifications: NotificationsConfig = {
		...(raw.VAPID_PUBLIC_KEY && raw.VAPID_PRIVATE_KEY && raw.VAPID_SUBJECT
			? {
					vapid: {
						publicKey: raw.VAPID_PUBLIC_KEY,
						privateKey: raw.VAPID_PRIVATE_KEY,
						subject: raw.VAPID_SUBJECT,
					},
				}
			: {}),
		...(raw.FCM_SERVICE_ACCOUNT_JSON
			? { fcm: parseFcmServiceAccountJson(raw.FCM_SERVICE_ACCOUNT_JSON) }
			: {}),
		...(raw.APNS_KEY && raw.APNS_KEY_ID && raw.APNS_TEAM_ID
			? {
					apns: apnsConfigSchema.parse({
						key: parseApnsKey(raw.APNS_KEY),
						keyId: raw.APNS_KEY_ID,
						teamId: raw.APNS_TEAM_ID,
						topic: raw.APNS_TOPIC,
					}),
				}
			: {}),
	};

	const pushProviders = configuredProviders(notifications);

	const corsOrigins = raw.CORS_ORIGINS
		? parseOrigins(raw.CORS_ORIGINS)
		: raw.NODE_ENV === "production"
			? []
			: DEVELOPMENT_ORIGINS;

	return {
		...raw,
		canProvisionCommunities: Boolean(raw.PDS_ADMIN_PASSWORD),
		pushProviders,
		notifications,
		gifsEnabled: Boolean(raw.KLIPY_API_KEY),
		corsOrigins,
		appviewDids: [
			raw.APPVIEW_DID,
			...raw.APPVIEW_DID_ALIASES.filter((did) => did !== raw.APPVIEW_DID),
		],
		telemetryEnabled:
			raw.NODE_ENV === "production" && !raw.COLIBRI_TELEMETRY_DISABLED && !raw.DO_NOT_TRACK,
		polyfillBucket: nodePolyfillBucket(raw),
	};
};

const describePolyfillBlobs = (config: Config): string => {
	const bucket = config.polyfillBucket;

	if (config.ROLES.includes("main")) {
		return bucket ? `bucket ${bucket.bucket}` : "disabled, no POLYFILL_S3_BUCKET";
	}

	if (bucket && config.MAIN_NODE_URL) {
		return `bucket ${bucket.bucket} at ${bucket.endpoint}, through the main node when it can't be reached`;
	}

	if (bucket) {
		return `bucket ${bucket.bucket} at ${bucket.endpoint}`;
	}

	return config.MAIN_NODE_URL
		? "read through the main node, no POLYFILL_S3_CLUSTER_ENDPOINT"
		: "disabled, no MAIN_NODE_URL";
};

export const describeConfig = (config: Config): Record<string, string> => {
	return {
		identity: config.APPVIEW_DID,
		identityAliases: config.appviewDids.length > 1 ? config.appviewDids.slice(1).join(" ") : "none",
		flavor: config.APPVIEW_FLAVOR,
		database: config.DATABASE_URL.startsWith("postgres") ? "postgres" : "libsql",
		sync: config.SYNC_THREAD ? "own thread" : "main thread",
		pds: config.PDS_URL,
		communities: config.canProvisionCommunities
			? "can be created"
			: "read only, no PDS admin password",
		push: config.pushProviders.length ? config.pushProviders.join(" and ") : "disabled",
		pushActions: config.PUSH_ACTION_SECRET ? "enabled" : "disabled, no PUSH_ACTION_SECRET",
		gifs: config.gifsEnabled ? "enabled" : "disabled",
		hostSignIn: config.HOST_OAUTH_PRIVATE_KEY ? "enabled" : "disabled, no HOST_OAUTH_PRIVATE_KEY",
		federation: config.FEDERATION_ENABLED ? "enabled" : "outbound only",
		voice: config.VOICE_ENABLED ? "enabled" : "disabled",
		polyfillBlobs: describePolyfillBlobs(config),
		cors: config.corsOrigins.length ? config.corsOrigins.join(" ") : "no browser origin allowed",
		blockedPds: config.LABELER_DID ?? "disabled, LABELER_DID is empty",
		jetstream: config.JETSTREAM_ENABLED
			? jetstreamEndpoint(config.JETSTREAM_URL).toString()
			: "disabled",
	};
};
