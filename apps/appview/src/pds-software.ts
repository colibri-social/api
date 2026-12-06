export type PdsSoftware =
	| "Bluesky"
	| "Reference PDS"
	| "Spaces PDS"
	| "Cocoon"
	| "Tranquil"
	| "other";

export type PdsSoftwareOptions = {
	fetch?: typeof globalThis.fetch;
	now?: () => number;
	concurrency?: number;
	timeoutMs?: number;
};

type CacheEntry = {
	software: PdsSoftware;
	expiresAt: number;
};

const KNOWN_TTL_MS = 24 * 60 * 60 * 1000;
const OTHER_TTL_MS = 60 * 60 * 1000;
const PROBE_TIMEOUT_MS = 8_000;
const PROBE_CONCURRENCY = 4;
const SEMVER = /^\d+\.\d+\.\d+$/;

export const isBlueskyHost = (hostname: string) => {
	return hostname === "bsky.social" || hostname.endsWith(".bsky.network");
};

export const classifyHealth = (body: unknown): PdsSoftware => {
	if (typeof body !== "object" || body === null) return "other";

	const { version, spacesMigration } = body as {
		version?: unknown;
		spacesMigration?: unknown;
	};

	if (typeof version !== "string") return "other";
	if (version.startsWith("cocoon ")) return "Cocoon";
	if (version.startsWith("tranquil ")) return "Tranquil";
	if (!SEMVER.test(version)) return "other";

	return spacesMigration === undefined ? "Reference PDS" : "Spaces PDS";
};

const hostnameOf = (pds: string) => {
	try {
		return new URL(pds).hostname;
	} catch {
		return null;
	}
};

export const createPdsSoftware = (options: PdsSoftwareOptions = {}) => {
	const fetch = options.fetch ?? globalThis.fetch;
	const now = options.now ?? Date.now;
	const concurrency = options.concurrency ?? PROBE_CONCURRENCY;
	const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
	const cache = new Map<string, CacheEntry>();
	const inFlight = new Map<string, Promise<PdsSoftware>>();
	const waiting: (() => void)[] = [];
	let running = 0;

	const acquire = async () => {
		if (running < concurrency) {
			running += 1;

			return;
		}

		await new Promise<void>((resolve) => waiting.push(resolve));
	};

	const release = () => {
		const next = waiting.shift();

		if (next) next();
		else running -= 1;
	};

	const probe = async (pds: string): Promise<PdsSoftware> => {
		await acquire();

		try {
			const res = await fetch(new URL("/xrpc/_health", pds), {
				signal: AbortSignal.timeout(timeoutMs),
			});

			if (!res.ok) return "other";

			return classifyHealth(await res.json());
		} catch {
			return "other";
		} finally {
			release();
		}
	};

	const remember = (pds: string, software: PdsSoftware) => {
		const ttl = software === "other" ? OTHER_TTL_MS : KNOWN_TTL_MS;

		cache.set(pds, { software, expiresAt: now() + ttl });

		return software;
	};

	return {
		lookup: (pds: string): Promise<PdsSoftware> => {
			const hostname = hostnameOf(pds);

			if (hostname === null) return Promise.resolve("other");
			if (isBlueskyHost(hostname)) return Promise.resolve("Bluesky");

			const cached = cache.get(pds);

			if (cached && cached.expiresAt > now()) {
				return Promise.resolve(cached.software);
			}

			const pending = inFlight.get(pds);

			if (pending) return pending;

			const result = probe(pds)
				.then((software) => remember(pds, software))
				.finally(() => inFlight.delete(pds));

			inFlight.set(pds, result);

			return result;
		},
	};
};
