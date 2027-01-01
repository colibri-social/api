import { randomUUID } from "node:crypto";
import { Secp256k1Keypair } from "@atproto/crypto";
import { type Database, openDatabase } from "@colibri-social/appview-db";
import {
	admitCommunityWrites,
	Bridges,
	CommunityLoader,
	CommunityProvisioner,
	CommunityWriter,
	LoaderCache,
	type SecretBox,
	spaceRegistry,
} from "@colibri-social/community";
import { createGifsClient, createPreviewCache, type LinkEmbed } from "@colibri-social/embeds";
import {
	type AtprotoIdentity,
	IdentityResolver,
	MissingPdsError,
	SERVICE_FRAGMENTS,
	ServiceAuth,
	serviceId,
} from "@colibri-social/identity";
import { COLLECTIONS } from "@colibri-social/lexicons";
import type { ProjectionDeps } from "@colibri-social/projections";
import { RepoHostMissingError, SpaceSyncEngine } from "@colibri-social/space-sync";
import { type Announcer, silentAnnouncer } from "./announce.js";
import { type AuthzChanges, createAuthzChanges } from "./authz-changes.js";
import { type Blocklist, createBlocklist } from "./blocklist/blocklist.js";
import { createBlockedHostStore } from "./blocklist/store.js";
import type { Config } from "./config.js";
import { createFederation } from "./context-federation.js";
import { authorityOf, createHostAccess } from "./context-hosts.js";
import { serviceAuthAudience } from "./did-web.js";
import {
	createLinkEmbedResolver,
	PREVIEW_CACHE_MAX_ENTRIES,
	PREVIEW_CACHE_TTL_MS,
} from "./link-embeds.js";
import { migrateUnderLock, waitForMigrations } from "./locks.js";
import { createLogger, type Logger } from "./logger.js";
import { count } from "./metrics.js";
import { createOptionalWrites } from "./optional-writes.js";
import { RateLimitReporter } from "./rate-limit-report.js";
import { drizzleIdentityStore, drizzleStoredPreviews, drizzleSyncStore } from "./stores.js";
import { localSyncControl, routedSyncControl } from "./sync-control.js";
import { appviewUserAgent, installUserAgent } from "./user-agent.js";
import type { VoiceRoster } from "./ws/voice.js";

export type BaseContext = Awaited<ReturnType<typeof createBaseContext>>;

const LOADER_CACHE = { ttlMs: 60_000, maxEntries: 50_000, settleMs: 5_000 };

const emptyVoiceRoster: VoiceRoster = {
	isJoined: () => false,
	apply: async () => {},
	settled: async () => {},
};

export const createBaseContext = async (
	config: Config,
	secrets: SecretBox,
	log: Logger = createLogger(config),
) => {
	installUserAgent(appviewUserAgent(config.PUBLIC_URL));

	const database: Database = openDatabase({
		url: config.DATABASE_URL,
		...(config.DATABASE_AUTH_TOKEN ? { authToken: config.DATABASE_AUTH_TOKEN } : {}),
		maxConnections: config.DATABASE_WRITE_MAX_CONNECTIONS ?? config.DATABASE_MAX_CONNECTIONS,
		...(config.DATABASE_READ_URL
			? {
					readUrl: config.DATABASE_READ_URL,
					readMaxConnections: config.DATABASE_READ_MAX_CONNECTIONS,
				}
			: {}),
		onPoolError: (error) => log.warn({ err: error }, "database.idleClientLost"),
	});

	if (!config.ROLES.includes("main")) {
		await waitForMigrations(database, log);
	} else if (!(await migrateUnderLock(database))) {
		log.warn("migrations.deferredReadOnly");
	}

	const keypair = await Secp256k1Keypair.import(config.SIGNING_KEY, {
		exportable: true,
	});

	const identityFetch =
		config.NODE_ENV !== "production" || config.PLC_URL.startsWith("http:")
			? { fetch: globalThis.fetch }
			: {};

	const identity = new IdentityResolver({
		...identityFetch,
		plcUrl: config.PLC_URL,
		staleSeconds: 60 * 60,
		maxSeconds: 24 * 60 * 60,
		store: drizzleIdentityStore(database),
		handleTtlSeconds: config.HANDLE_CACHE_TTL_SECONDS,
		negativeHandleTtlSeconds: config.HANDLE_NEGATIVE_CACHE_TTL_SECONDS,
		handleConcurrency: config.IDENTITY_CONCURRENCY,
		onStoreError: (operation, error, dids) => {
			log.warn({ err: error, operation, dids }, "identity.cacheFailed");
		},
	});

	const blocklist = createBlocklist({
		source: config.LABELER_DID,
		ownHosts: [config.PDS_URL, config.PDS_LOCAL_URL],
		store: createBlockedHostStore(database),
		identity,
		log,
	});

	await blocklist.reload();

	const serviceAuth = new ServiceAuth({
		audience: serviceAuthAudience(config.appviewDids),
		maxLifetimeSeconds: config.SERVICE_AUTH_MAX_LIFETIME_SECONDS,
		resolver: identity,
		isBlocked: (did) => blocklist.isActorBlocked(did, "auth"),
	});

	const hostAccess = await createHostAccess({
		config,
		log,
		database,
		secrets,
		identity,
		identityFetch,
	});

	const { pds, admin, credentials, rateLimitKeys } = hostAccess;
	const { notifyTokens, spaceClient, spaceCredentials } = hostAccess;

	const cacheLookups = (cache: string) => {
		return (kind: string, hit: boolean) => {
			count("loaderCacheLookups", { cache, kind, result: hit ? "hit" : "miss" });
		};
	};

	const loader = new CommunityLoader({
		db: database.db,
		tables: database.tables,
		cache: { ...LOADER_CACHE, onLookup: cacheLookups("loader") },
	});

	const authzChanges = createAuthzChanges();

	const movedCache = new LoaderCache({ ...LOADER_CACHE, onLookup: cacheLookups("moved") });

	authzChanges.subscribe((change) => {
		if (change.collection === COLLECTIONS.label) {
			movedCache.invalidate(change.community);

			return;
		}

		loader.invalidate(change.community);
	});

	const rateLimitReporter = new RateLimitReporter(log);

	const projections: ProjectionDeps = {
		db: database.db,
		tables: database.tables,
		now: () => new Date().toISOString(),
		admit: admitCommunityWrites(database.tables),
		onSkipped: (ref, reason) =>
			log.warn({ space: ref.space.uri, collection: ref.collection, reason }, "record.skipped"),
		burstLimits: {
			messages: config.RATE_LIMIT_MESSAGES,
			reactions: config.RATE_LIMIT_REACTIONS,
		},
		onRateLimited: (ref, hit) => rateLimitReporter.report(ref, hit, "sync"),
		onAuthzChanged: (change) => authzChanges.publish(change),
	};

	const writer = new CommunityWriter({
		credentials,
		mirror: { db: database.db, tables: database.tables, projections },
	});

	const bridges = new Bridges({
		db: database.db,
		tables: database.tables,
		loader,
		writer,
		importRateLimit: {
			capacity: config.BRIDGE_IMPORT_BURST,
			refillPerSecond: config.BRIDGE_IMPORT_RATE,
		},
		keyedImportRateLimit: {
			capacity: config.BRIDGE_IMPORT_BURST_WITH_KEY,
			refillPerSecond: config.BRIDGE_IMPORT_RATE_WITH_KEY,
		},
		hasRateLimitKey: (community) => rateLimitKeys.isActive(community),
	});

	const syncStore = drizzleSyncStore(database, projections, {
		threadIdleSeconds: config.THREAD_IDLE_SECONDS,
	});

	const repoHostOf = async (did: string, lookup: Promise<AtprotoIdentity>): Promise<string> => {
		const resolved = await lookup.catch((error: unknown) => {
			if (error instanceof MissingPdsError) {
				throw new RepoHostMissingError(did, { cause: error });
			}

			throw error;
		});

		return resolved.pds ?? config.PDS_URL;
	};

	const syncEngine = new SpaceSyncEngine({
		client: spaceClient,
		credentials: spaceCredentials,
		store: syncStore,
		hosts: {
			hostFor: (did) => repoHostOf(did, identity.resolveDid(did)),
			refresh: (did) => repoHostOf(did, identity.recheckDid(did)),
			forget: (did) => identity.forget(did),
		},
		keys: identity,
		isBlocked: (did) => blocklist.isActorBlocked(did, "sync"),
		canRenew: async (space) => {
			const authority = authorityOf(space);

			return authority !== null && (await credentials.has(authority));
		},
		concurrency: config.SYNC_WORKERS,
		maxRepoBytes: config.SYNC_MAX_CAR_BYTES,
		workerThreads: config.SYNC_WORKER_THREADS,
		sweepIntervalMs: config.SYNC_SWEEP_SECONDS * 1000,
		...(config.SYNC_IDLE_AFTER_SECONDS > 0
			? {
					idle: {
						idleAfterMs: config.SYNC_IDLE_AFTER_SECONDS * 1000,
						idleSweepIntervalMs: config.SYNC_IDLE_SWEEP_SECONDS * 1000,
					},
				}
			: {}),
		log: (event, detail, level = "warn") => log[level](detail, event),
	});

	syncEngine.on("spaceDeleted", (uri) => notifyTokens.forget(uri));

	const { control: sync, route: routeSync } = routedSyncControl(localSyncControl(syncEngine, log));

	const spaces = spaceRegistry({
		database,
		onRegistered: (uri) => {
			sync.sweepNewSpace(uri);
		},
		onForgotten: (uri) => {
			sync.notifySpaceDeleted(uri);
		},
	});

	const provisioner = new CommunityProvisioner({
		pds,
		admin,
		credentials,
		spaces,
		handleDomain: config.COMMUNITY_HANDLE_DOMAIN,
		appviewService: serviceId(config.APPVIEW_DID, SERVICE_FRAGMENTS.appview),
		requiresInviteCode: config.PDS_REQUIRES_INVITE,
		...(config.COMMUNITY_EMAIL_DOMAIN ? { emailDomain: config.COMMUNITY_EMAIL_DOMAIN } : {}),
	});

	const gifs = config.KLIPY_API_KEY ? createGifsClient({ apiKey: config.KLIPY_API_KEY }) : null;

	const previews = createPreviewCache<LinkEmbed>({
		maxEntries: PREVIEW_CACHE_MAX_ENTRIES,
		ttlMs: PREVIEW_CACHE_TTL_MS,
	});

	const optionalWrites = createOptionalWrites({ log });
	const storedPreviews = drizzleStoredPreviews(database);

	const linkEmbeds = createLinkEmbedResolver({
		cache: previews,
		log,
		stored: {
			load: storedPreviews.load,
			save: async (key, embed) => {
				await optionalWrites.run(() => storedPreviews.save(key, embed));
			},
		},
		gifs,
	});

	const federation = createFederation({
		config,
		log,
		database,
		identity,
		credentials,
		keypair,
		blocklist,
	});

	return {
		...hostAccess,
		...federation,
		nodeId: config.NODE_ID ?? `local-${randomUUID()}`,
		announce: silentAnnouncer as Announcer,
		voiceRoster: emptyVoiceRoster as VoiceRoster,
		authzChanges: authzChanges as AuthzChanges,
		movedCache: movedCache as LoaderCache | undefined,
		blocklist: blocklist as Blocklist | undefined,
		config,
		log,
		database,
		keypair,
		identity,
		serviceAuth,
		rateLimitReporter,
		loader,
		writer,
		bridges,
		spaces,
		provisioner,
		projections,
		sync,
		routeSync,
		syncEngine,
		syncStore,
		gifs,
		previews,
		linkEmbeds,
		optionalWrites,
	};
};
