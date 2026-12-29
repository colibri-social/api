import { getPds, IdResolver } from "@atproto/identity";
import { mapWithConcurrency } from "./concurrency.js";
import { BackgroundRefreshCache, shareInFlightLookups } from "./did-cache.js";
import { IdentityResolutionError, MissingKemKeyError, MissingPdsError } from "./errors.js";
import { FailedLookups, isUnanswered } from "./failed-lookups.js";
import { ParsedDocuments } from "./parsed-documents.js";

export type AtprotoIdentity = {
	did: string;
	handle: string | null;
	pds: string | null;
	signingKey: string;
};

export type ServiceIdentity = Omit<AtprotoIdentity, "pds">;

export type CachedIdentity = {
	did: string;
	handle: string | null;
	handleVerified: boolean | null;
	pds: string | null;
	signingKey: string | null;
	fetchedAt: Date;
};

export type IdentityStore = {
	load: (dids: readonly string[]) => Promise<Map<string, CachedIdentity>>;
	save: (entries: readonly CachedIdentity[]) => Promise<void>;
};

export type IdentityResolverOptions = {
	plcUrl: string;
	staleSeconds: number;
	maxSeconds: number;
	store?: IdentityStore;
	handleTtlSeconds?: number;
	negativeHandleTtlSeconds?: number;
	handleConcurrency?: number;
	fetch?: typeof globalThis.fetch;
	onStoreError?: (operation: "load" | "save", error: unknown, dids: number) => void;
};

export type IdentityObserver = (identity: AtprotoIdentity) => void;

const DEFAULT_HANDLE_TTL_SECONDS = 24 * 60 * 60;
const DEFAULT_NEGATIVE_HANDLE_TTL_SECONDS = 5 * 60;
const DEFAULT_HANDLE_CONCURRENCY = 12;
const HANDLE_DID_TTL_MS = 10 * 60_000;
const HANDLE_DIDS_MAX = 10_000;
const RECHECK_INTERVAL_MS = 60_000;
const RECHECKED_DIDS_MAX = 10_000;

type ResolvedHandle = {
	did: string;
	handle: string | null;
	verified: boolean;
	unanswered: boolean;
	pds: string | null;
	signingKey: string | null;
};

export class IdentityResolver {
	private readonly resolver: IdResolver;
	private readonly observers = new Set<IdentityObserver>();
	private readonly store: IdentityStore | undefined;
	private readonly handleTtlMs: number;
	private readonly negativeHandleTtlMs: number;
	private readonly handleConcurrency: number;
	private readonly revalidating = new Set<string>();
	private readonly failedLookups: FailedLookups;
	private readonly onStoreError: IdentityResolverOptions["onStoreError"];
	private readonly handleDids = new Map<string, { did: string; at: number }>();
	private readonly handleLookups = new Map<string, Promise<string>>();
	private readonly recheckedAt = new Map<string, number>();
	private readonly documents = new ParsedDocuments();

	constructor(options: IdentityResolverOptions) {
		this.resolver = new IdResolver({
			plcUrl: options.plcUrl,
			didCache: new BackgroundRefreshCache(options.staleSeconds * 1000, options.maxSeconds * 1000),
			...(options.fetch ? { fetch: options.fetch } : {}),
		});

		shareInFlightLookups(this.resolver.did);

		this.store = options.store;
		this.handleTtlMs = (options.handleTtlSeconds ?? DEFAULT_HANDLE_TTL_SECONDS) * 1000;

		this.negativeHandleTtlMs =
			(options.negativeHandleTtlSeconds ?? DEFAULT_NEGATIVE_HANDLE_TTL_SECONDS) * 1000;

		this.failedLookups = new FailedLookups(this.negativeHandleTtlMs);
		this.onStoreError = options.onStoreError;
		this.handleConcurrency = options.handleConcurrency ?? DEFAULT_HANDLE_CONCURRENCY;
	}

	onResolved(observer: IdentityObserver): () => void {
		this.observers.add(observer);

		return () => this.observers.delete(observer);
	}

	async resolveDid(did: string, forceRefresh = false): Promise<AtprotoIdentity> {
		const data = await this.atprotoDocument(did, forceRefresh);

		if (!data.pds) {
			throw new MissingPdsError(did);
		}

		if (!data.did || !data.signingKey) {
			throw new IdentityResolutionError(did, `could not resolve ${did}`);
		}

		const identity: AtprotoIdentity = {
			did: data.did,
			handle: data.handle || null,
			pds: data.pds,
			signingKey: data.signingKey,
		};

		for (const observe of this.observers) observe(identity);

		return identity;
	}

	async recheckDid(did: string): Promise<AtprotoIdentity> {
		const checkedAt = this.recheckedAt.get(did);

		if (checkedAt !== undefined && Date.now() - checkedAt < RECHECK_INTERVAL_MS) {
			return this.resolveDid(did);
		}

		const identity = await this.resolveDid(did, true);

		this.rememberRecheck(did);

		return identity;
	}

	async forget(did: string): Promise<void> {
		this.recheckedAt.delete(did);

		await this.resolver.did.cache?.clearEntry(did);
	}

	private rememberRecheck(did: string): void {
		this.recheckedAt.delete(did);
		this.recheckedAt.set(did, Date.now());

		const oldest = this.recheckedAt.keys().next().value;

		if (this.recheckedAt.size > RECHECKED_DIDS_MAX && oldest !== undefined) {
			this.recheckedAt.delete(oldest);
		}
	}

	async resolveHandle(handle: string): Promise<string> {
		const known = this.handleDids.get(handle);

		if (known && Date.now() - known.at < HANDLE_DID_TTL_MS) return known.did;

		const running = this.handleLookups.get(handle);

		if (running) return running;

		const started = this.lookUpHandle(handle)
			.then((did) => {
				this.rememberHandle(handle, did);

				return did;
			})
			.finally(() => this.handleLookups.delete(handle));

		this.handleLookups.set(handle, started);

		return started;
	}

	private rememberHandle(handle: string, did: string): void {
		this.handleDids.delete(handle);
		this.handleDids.set(handle, { did, at: Date.now() });

		const oldest = this.handleDids.keys().next().value;

		if (this.handleDids.size > HANDLE_DIDS_MAX && oldest !== undefined) {
			this.handleDids.delete(oldest);
		}
	}

	private async lookUpHandle(handle: string): Promise<string> {
		const did = await this.resolver.handle.resolve(handle).catch((cause) => {
			throw new IdentityResolutionError(handle, `could not resolve ${handle}`, { cause });
		});

		if (!did) throw new IdentityResolutionError(handle, `${handle} does not resolve to a DID`);

		return did;
	}

	async resolveVerifiedHandle(did: string): Promise<string | null> {
		const resolved = await this.resolveVerifiedHandles([did]);

		return resolved.get(did) ?? null;
	}

	async resolveVerifiedHandles(dids: readonly string[]): Promise<Map<string, string | null>> {
		const unique = [...new Set(dids)];
		const out = new Map<string, string | null>();

		if (unique.length === 0) return out;

		const cached = await this.loadStored(unique);
		const misses: string[] = [];
		const stale: string[] = [];

		for (const did of unique) {
			const row = cached?.get(did);

			if (row && row.handleVerified !== null) {
				out.set(did, row.handleVerified ? row.handle : null);

				if (!this.isFresh(row)) stale.push(did);

				continue;
			}

			if (this.failedLookups.has(did)) {
				out.set(did, null);

				continue;
			}

			misses.push(did);
		}

		this.revalidate(stale);

		if (misses.length === 0) return out;

		const resolved = await mapWithConcurrency(misses, this.handleConcurrency, (did) =>
			this.verifyHandle(did),
		);

		for (const entry of resolved) out.set(entry.did, entry.verified ? entry.handle : null);

		if (cached) void this.remember(resolved);

		return out;
	}

	async resolveAtIdentifier(identifier: string): Promise<AtprotoIdentity> {
		const did = identifier.startsWith("did:") ? identifier : await this.resolveHandle(identifier);

		return this.resolveDid(did);
	}

	async resolveServiceIdentity(identifier: string): Promise<ServiceIdentity> {
		const did = identifier.startsWith("did:") ? identifier : await this.resolveHandle(identifier);
		const data = await this.atprotoDocument(did, false);

		if (!data.did || !data.signingKey) {
			throw new IdentityResolutionError(did, `could not resolve ${did}`);
		}

		return {
			did: data.did,
			handle: data.handle || null,
			signingKey: data.signingKey,
		};
	}

	signingKeyFor = async (issuer: string, forceRefresh: boolean): Promise<string> => {
		const did = issuer.split("#")[0] as string;

		if (!did.startsWith("did:plc:") && !did.startsWith("did:web:")) {
			throw new IdentityResolutionError(did, `${did} is not a did:plc or did:web identity`);
		}

		return this.resolver.did.resolveAtprotoKey(did, forceRefresh).catch((cause) => {
			throw new IdentityResolutionError(did, `could not resolve ${did}`, { cause });
		});
	};

	kemKeyFor = async (did: string, forceRefresh = false): Promise<string> => {
		const key = await this.publishedKey(did, "atproto_kem", forceRefresh);

		if (key) return key;
		if (!forceRefresh) return this.kemKeyFor(did, true);

		throw new MissingKemKeyError(did);
	};

	labelKeyFor = async (did: string, forceRefresh = false): Promise<string> => {
		const key = await this.publishedKey(did, "atproto_label", forceRefresh);

		if (key) return key;
		if (!forceRefresh) return this.labelKeyFor(did, true);

		throw new IdentityResolutionError(did, `${did} publishes no #atproto_label key`);
	};

	serviceEndpointFor = async (
		did: string,
		fragment: string,
		forceRefresh = false,
	): Promise<string | undefined> => {
		const document = await this.resolver.did.resolve(did, forceRefresh).catch((cause) => {
			throw new IdentityResolutionError(did, `could not resolve ${did}`, { cause });
		});

		const service = document?.service?.find(
			(entry) => entry.id === `#${fragment}` || entry.id === `${did}#${fragment}`,
		);

		return typeof service?.serviceEndpoint === "string" ? service.serviceEndpoint : undefined;
	};

	private async publishedKey(
		did: string,
		fragment: string,
		forceRefresh: boolean,
	): Promise<string | undefined> {
		const document = await this.resolver.did.resolve(did, forceRefresh).catch((cause) => {
			throw new IdentityResolutionError(did, `could not resolve ${did}`, { cause });
		});

		return document ? this.documents.key(document, did, fragment) : undefined;
	}

	private async atprotoDocument(did: string, forceRefresh: boolean) {
		const document = await this.resolver.did.resolve(did, forceRefresh).catch(async (cause) => {
			throw await this.resolutionFailure(did, cause);
		});

		if (!document) {
			throw new IdentityResolutionError(did, `could not resolve ${did}`);
		}

		return this.documents.atproto(document);
	}

	private async resolutionFailure(did: string, cause: unknown): Promise<IdentityResolutionError> {
		const document = await this.resolver.did.resolve(did).catch(() => null);

		if (document && !getPds(document)) return new MissingPdsError(did, { cause });

		return new IdentityResolutionError(did, `could not resolve ${did}`, { cause });
	}

	private async verifyHandle(did: string): Promise<ResolvedHandle> {
		let unanswered = false;

		const identity = await this.resolveDid(did).catch((error: unknown) => {
			unanswered = isUnanswered(error);

			return null;
		});

		if (unanswered) this.failedLookups.add(did);

		if (!identity?.handle) {
			return {
				did,
				handle: null,
				verified: false,
				unanswered,
				pds: identity?.pds ?? null,
				signingKey: identity?.signingKey ?? null,
			};
		}

		const claimed = await this.resolveHandle(identity.handle).catch(() => null);

		return {
			did,
			handle: identity.handle,
			verified: claimed === did,
			unanswered,
			pds: identity.pds,
			signingKey: identity.signingKey,
		};
	}

	private revalidate(dids: readonly string[]): void {
		const due = dids.filter((did) => {
			return !this.revalidating.has(did) && !this.failedLookups.has(did);
		});

		if (due.length === 0) return;

		for (const did of due) this.revalidating.add(did);

		void mapWithConcurrency(due, this.handleConcurrency, (did) => this.verifyHandle(did))
			.then((resolved) => this.remember(resolved))
			.catch(() => undefined)
			.finally(() => {
				for (const did of due) this.revalidating.delete(did);
			});
	}

	private async loadStored(dids: readonly string[]): Promise<Map<string, CachedIdentity> | null> {
		if (!this.store) return null;

		return this.store.load(dids).catch((error: unknown) => {
			this.onStoreError?.("load", error, dids.length);

			return null;
		});
	}

	private async remember(resolved: readonly ResolvedHandle[]): Promise<void> {
		const entries = resolved.filter((entry) => !entry.unanswered);

		if (!this.store || entries.length === 0) return;

		const fetchedAt = new Date();

		await this.store
			.save(
				entries.map((entry) => ({
					did: entry.did,
					handle: entry.handle,
					handleVerified: entry.verified,
					pds: entry.pds,
					signingKey: entry.signingKey,
					fetchedAt,
				})),
			)
			.catch((error: unknown) => this.onStoreError?.("save", error, entries.length));
	}

	private isFresh(row: CachedIdentity): boolean {
		const ttl = row.handleVerified ? this.handleTtlMs : this.negativeHandleTtlMs;

		return Date.now() - row.fetchedAt.getTime() < ttl;
	}
}
