import { join } from "node:path";
import {
	BlobCache,
	BlobNotFoundError,
	BlobService,
	DiskOriginalCache,
	DiskVariantCache,
	limitImageJobs,
} from "@colibri-social/blobs";
import { SecretBox } from "@colibri-social/community";
import { createTtlCache } from "@colibri-social/embeds";
import { createVoiceSfu, parseIceServers } from "@colibri-social/voice";
import {
	ARTWORK_CACHE_MAX_ENTRIES,
	ARTWORK_CACHE_TTL_MS,
	type ArtworkEntry,
} from "./activity-artwork.js";
import { GAME_CACHE_MAX_ENTRIES, GAME_CACHE_TTL_MS, type GameEntry } from "./activity-game.js";
import { actorBlocked } from "./blocklist/blocklist.js";
import { createConfigStore } from "./cluster/config-store.js";
import { fallbackBlobBucket } from "./cluster/fallback-bucket.js";
import { createRegistry } from "./cluster/registry.js";
import { remoteBlobBucket } from "./cluster/remote-bucket.js";
import type { WriteProxy } from "./cluster/write-proxy.js";
import type { Config } from "./config.js";
import { createBaseContext } from "./context-base.js";
import { buildDidDocuments } from "./did-web.js";
import { createDrainState } from "./drain.js";
import type { LoadWatch } from "./load-watch.js";
import type { Logger } from "./logger.js";
import { count } from "./metrics.js";
import { keepAliveFetch } from "./outbound-fetch.js";
import { polyfillBlobIndex, polyfillBlobSource, polyfillBucket } from "./polyfill/blobs.js";
import { turnCredentialsFor } from "./turn.js";
import { appviewUserAgent, withUserAgent } from "./user-agent.js";
import { createVideoArtworkClient } from "./video-artwork.js";
import { createVoiceCalls } from "./voice-calls.js";

export type AppContext = Awaited<ReturnType<typeof createContext>>;

export const createContext = async (config: Config) => {
	const secrets = await SecretBox.fromBase64(config.CREDENTIAL_ENCRYPTION_KEY);
	const base = await createBaseContext(config, secrets);
	const { log, database, identity, keypair, nodeId, spaceClient, syncEngine } = base;

	const ownBucket = polyfillBucket(config.polyfillBucket);
	const blobNodes = createRegistry(database);

	const currentMainUrl = async (): Promise<string | null> => {
		const main = await blobNodes.mainNode().catch(() => null);

		if (!main) {
			return config.MAIN_NODE_URL ?? null;
		}

		return main.id === config.NODE_ID ? null : main.tailnetUrl;
	};

	const mainBucket =
		!config.ROLES.includes("main") && config.MAIN_NODE_URL
			? remoteBlobBucket({
					mainUrl: currentMainUrl,
					secretFile: config.NODE_SECRET_FILE,
				})
			: null;

	const polyfillBlobs = {
		index: polyfillBlobIndex(database),
		ownBucket,
		bucket:
			ownBucket && mainBucket
				? fallbackBlobBucket({ direct: ownBucket, fallback: mainBucket, log })
				: (ownBucket ?? mainBucket),
	};

	if (config.BLOB_RENDER_CONCURRENCY) limitImageJobs(config.BLOB_RENDER_CONCURRENCY);

	const blobs = new BlobService({
		spaceClient,
		polyfill: polyfillBlobSource(polyfillBlobs.index, polyfillBlobs.bucket, database),
		hosts: {
			hostFor: async (did) => {
				if (await actorBlocked(base, did, "blob")) throw new BlobNotFoundError();

				return (await identity.resolveDid(did)).pds ?? config.PDS_URL;
			},
			refresh: async (did) => {
				if (await actorBlocked(base, did, "blob")) throw new BlobNotFoundError();

				return (await identity.recheckDid(did)).pds ?? config.PDS_URL;
			},
		},
		cache: new BlobCache({ maxBytes: config.BLOB_CACHE_MAX_BYTES }),
		fetch: withUserAgent(keepAliveFetch(), appviewUserAgent(config.PUBLIC_URL)),
		onSource: (source, variant) => count("blobSources", { source, variant }),
		...(config.BLOB_DISK_CACHE_MAX_BYTES > 0
			? {
					disk: new DiskVariantCache({
						directory: config.BLOB_DISK_CACHE_DIR,
						maxBytes: config.BLOB_DISK_CACHE_MAX_BYTES,
					}),
				}
			: {}),
		...(config.BLOB_DISK_ORIGINAL_MAX_BYTES > 0
			? {
					originals: new DiskOriginalCache({
						directory: join(config.BLOB_DISK_CACHE_DIR, "originals"),
						maxBytes: config.BLOB_DISK_ORIGINAL_MAX_BYTES,
					}),
				}
			: {}),
	});

	const artwork = createTtlCache<ArtworkEntry>({
		maxEntries: ARTWORK_CACHE_MAX_ENTRIES,
		ttlMs: ARTWORK_CACHE_TTL_MS,
	});

	const games = createTtlCache<GameEntry>({
		maxEntries: GAME_CACHE_MAX_ENTRIES,
		ttlMs: GAME_CACHE_TTL_MS,
	});

	const videoArtwork = config.VIDEO_ARTWORK_ENABLED ? createVideoArtworkClient({ log }) : null;

	const voice =
		config.VOICE_ENABLED && config.ROLES.includes("voice")
			? await createVoiceSfu({
					listenIp: config.SFU_LISTEN_IP,
					rtcPort: config.SFU_RTC_PORT,
					iceServers: parseIceServers(config.SFU_ICE_SERVERS),
					initialAvailableOutgoingBitrate: config.SFU_INITIAL_OUTGOING_BITRATE,
					participantsPerWorker: config.SFU_PARTICIPANTS_PER_WORKER,
					...(config.SFU_WORKER_COUNT ? { workerCount: config.SFU_WORKER_COUNT } : {}),
					...(config.SFU_ANNOUNCED_IP ? { announcedIp: config.SFU_ANNOUNCED_IP } : {}),
				})
			: null;

	voice?.on("room-close-failed", ({ channel, error }) =>
		log.error({ channel, err: error }, "voice.roomCloseFailed"),
	);

	voice?.on("worker-died", ({ pid, error }) => log.error({ pid, err: error }, "voice.workerDied"));

	const didDocuments = buildDidDocuments(
		{ dids: config.appviewDids, publicUrl: config.PUBLIC_URL },
		keypair,
	);

	return {
		...base,
		drain: createDrainState(),
		registry: createRegistry(database),
		clusterConfig: createConfigStore(database, secrets),
		writeProxy: null as WriteProxy | null,
		load: null as LoadWatch | null,
		voiceCalls: createVoiceCalls({
			database,
			nodeId,
			region: config.NODE_REGION,
		}),
		turn: turnCredentialsFor(config, log),
		blobs,
		polyfillBlobs,
		artwork,
		games,
		videoArtwork,
		voice,
		didDocuments,
		close: async () => {
			base.blocklist?.stop();
			await syncEngine.stop();
			await voice?.close();
			await database.close();
		},
	};
};

export type { Logger };
