import { type DidDocument, type DidResolver, MemoryCache } from "@atproto/identity";

const REFRESH_RETRY_MS = 60_000;

export class BackgroundRefreshCache extends MemoryCache {
	private readonly refreshing = new Set<string>();
	private readonly attemptedAt = new Map<string, number>();

	override async refreshCache(
		did: string,
		getDoc: () => Promise<DidDocument | null>,
	): Promise<void> {
		const now = Date.now();

		if (this.refreshing.has(did)) return;
		if (now - (this.attemptedAt.get(did) ?? 0) < REFRESH_RETRY_MS) return;

		this.refreshing.add(did);
		this.attemptedAt.set(did, now);

		void super
			.refreshCache(did, getDoc)
			.then(
				() => this.attemptedAt.delete(did),
				() => {},
			)
			.finally(() => this.refreshing.delete(did));
	}
}

export const shareInFlightLookups = (resolver: DidResolver): void => {
	const inFlight = new Map<string, Promise<DidDocument | null>>();
	const resolve = resolver.resolve.bind(resolver);

	resolver.resolve = (did, forceRefresh = false) => {
		const key = `${forceRefresh ? "fresh" : "cached"} ${did}`;
		const running = inFlight.get(key);

		if (running) return running;

		const started = resolve(did, forceRefresh).finally(() => inFlight.delete(key));

		inFlight.set(key, started);

		return started;
	};
};
