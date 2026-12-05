import type { Queryable, Schema } from "@colibri-social/appview-db";
import type { HostHeaders } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import type { SecretBox } from "./crypto.js";

export type RateLimitKeyStatus = "active" | "rejected";

export type RateLimitKeyView = {
	status: RateLimitKeyStatus;
	setBy: string;
	setAt: string;
	rejectedAt?: string;
};

export type RateLimitProbe = "valid" | "keyRejected" | "rateLimitsOff" | "unreachable";

export type RateLimitKeysDeps = {
	db: Queryable;
	tables: Schema;
	secrets: SecretBox;
	fetch?: typeof globalThis.fetch;
	now?: () => Date;
	cacheMs?: number;
	recheckMs?: number;
	log?: (event: string, detail: Record<string, unknown>) => void;
};

type CachedKey = {
	pdsEndpoint: string;
	key: string;
	rejected: boolean;
};

type CacheEntry = {
	value: CachedKey | null;
	at: number;
};

export const RATE_LIMIT_BYPASS_HEADER = "x-ratelimit-bypass";

const PROBE_METHOD = "com.atproto.server.describeServer";
const PROBE_TIMEOUT_MS = 10_000;
const DEFAULT_CACHE_MS = 60_000;
const DEFAULT_RECHECK_MS = 60_000;

const normalizeEndpoint = (endpoint: string) => {
	return endpoint.replace(/\/+$/, "");
};

export const probeRateLimitKey = async (
	service: string,
	key: string,
	fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<RateLimitProbe> => {
	const url = `${normalizeEndpoint(service)}/xrpc/${PROBE_METHOD}`;

	const limited = async (headers: Record<string, string>) => {
		const response = await fetchImpl(url, {
			headers: { accept: "application/json", ...headers },
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});

		await response.body?.cancel().catch(() => undefined);

		if (response.status >= 500) throw new Error(`the server answered ${response.status}`);

		return response.status === 429 || response.headers.has("ratelimit-limit");
	};

	try {
		const plain = await limited({});
		const keyed = await limited({ [RATE_LIMIT_BYPASS_HEADER]: key });

		if (!plain && !keyed) return "rateLimitsOff";

		return keyed ? "keyRejected" : "valid";
	} catch {
		return "unreachable";
	}
};

export class RateLimitKeys implements HostHeaders {
	private readonly cache = new Map<string, CacheEntry>();
	private readonly lastRecheck = new Map<string, number>();
	private readonly now: () => Date;

	constructor(private readonly deps: RateLimitKeysDeps) {
		this.now = deps.now ?? (() => new Date());
	}

	probe(service: string, key: string): Promise<RateLimitProbe> {
		return probeRateLimitKey(service, key, this.deps.fetch);
	}

	async set(input: {
		community: string;
		pdsEndpoint: string;
		key: string;
		setBy: string;
	}): Promise<RateLimitKeyView> {
		const table = this.deps.tables.hostRateLimitKeys;
		const sealed = await this.deps.secrets.seal(input.key);
		const setAt = this.now().toISOString();

		const row = {
			community: input.community,
			pdsEndpoint: normalizeEndpoint(input.pdsEndpoint),
			keyCiphertextBase64: sealed.ciphertextBase64,
			keyNonceBase64: sealed.nonceBase64,
			setBy: input.setBy,
			setAt,
			rejectedAt: null,
		};

		await this.deps.db
			.insert(table)
			.values(row)
			.onConflictDoUpdate({ target: table.community, set: row });

		this.forgetCached(input.community);

		return { status: "active", setBy: input.setBy, setAt };
	}

	async remove(community: string): Promise<void> {
		const table = this.deps.tables.hostRateLimitKeys;

		await this.deps.db.delete(table).where(eq(table.community, community));

		this.forgetCached(community);
	}

	async view(community: string): Promise<RateLimitKeyView | null> {
		const row = await this.row(community);

		if (!row) return null;

		return {
			status: row.rejectedAt ? "rejected" : "active",
			setBy: row.setBy,
			setAt: row.setAt,
			...(row.rejectedAt ? { rejectedAt: row.rejectedAt } : {}),
		};
	}

	async isActive(community: string): Promise<boolean> {
		const cached = await this.cached(community);

		return cached !== null && !cached.rejected;
	}

	async markRejected(community: string): Promise<void> {
		const table = this.deps.tables.hostRateLimitKeys;

		await this.deps.db
			.update(table)
			.set({ rejectedAt: this.now().toISOString() })
			.where(eq(table.community, community));

		this.forgetCached(community);
		this.deps.log?.("rateLimitKey.rejected", { community });
	}

	async headersFor(
		community: string,
		service: string,
	): Promise<Record<string, string> | undefined> {
		const cached = await this.cached(community);

		if (!cached || cached.rejected) return undefined;
		if (cached.pdsEndpoint !== normalizeEndpoint(service)) return undefined;

		return { [RATE_LIMIT_BYPASS_HEADER]: cached.key };
	}

	rateLimited(community: string, service: string): void {
		const at = this.now().getTime();
		const last = this.lastRecheck.get(community) ?? 0;

		if (at - last < (this.deps.recheckMs ?? DEFAULT_RECHECK_MS)) return;

		this.lastRecheck.set(community, at);

		void this.recheck(community, service).catch((error: unknown) => {
			this.deps.log?.("rateLimitKey.recheckFailed", { community, err: error });
		});
	}

	private async recheck(community: string, service: string): Promise<void> {
		const cached = await this.cached(community);

		if (!cached || cached.rejected) return;

		const result = await this.probe(service, cached.key);

		if (result === "keyRejected") await this.markRejected(community);
	}

	private async row(community: string) {
		const table = this.deps.tables.hostRateLimitKeys;

		const [row] = await this.deps.db
			.select()
			.from(table)
			.where(eq(table.community, community))
			.limit(1);

		return row;
	}

	private async cached(community: string): Promise<CachedKey | null> {
		const at = this.now().getTime();
		const entry = this.cache.get(community);

		if (entry && at - entry.at < (this.deps.cacheMs ?? DEFAULT_CACHE_MS)) {
			return entry.value;
		}

		const value = await this.load(community);

		this.cache.set(community, { value, at });

		return value;
	}

	private async load(community: string): Promise<CachedKey | null> {
		const row = await this.row(community);

		if (!row) return null;

		const key = await this.deps.secrets
			.open({
				ciphertextBase64: row.keyCiphertextBase64,
				nonceBase64: row.keyNonceBase64,
			})
			.catch(() => null);

		if (key === null) return null;

		return {
			pdsEndpoint: row.pdsEndpoint,
			key,
			rejected: row.rejectedAt !== null,
		};
	}

	private forgetCached(community: string): void {
		this.cache.delete(community);
	}
}
