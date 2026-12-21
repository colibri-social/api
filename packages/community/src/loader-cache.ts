export type LoaderCacheOptions = {
	ttlMs: number;
	maxEntries: number;
	settleMs: number;
	now?: () => number;
	schedule?: (run: () => void, delayMs: number) => void;
	onLookup?: (kind: string, hit: boolean) => void;
};

type Entry = {
	at: number;
	value: Promise<unknown>;
};

export class LoaderCache {
	private readonly byCommunity = new Map<string, Map<string, Entry>>();
	private readonly now: () => number;
	private readonly schedule: (run: () => void, delayMs: number) => void;
	private size = 0;

	constructor(private readonly options: LoaderCacheOptions) {
		this.now = options.now ?? Date.now;

		this.schedule =
			options.schedule ??
			((run, delayMs) => {
				setTimeout(run, delayMs).unref?.();
			});
	}

	get<T>(community: string, key: string, load: () => Promise<T>): Promise<T> {
		const at = this.now();
		const entries = this.byCommunity.get(community);
		const hit = entries?.get(key);

		const fresh = hit !== undefined && at - hit.at < this.options.ttlMs;

		this.options.onLookup?.(key.split(" ", 1)[0] ?? key, fresh);

		if (hit && fresh) return hit.value as Promise<T>;

		if (hit) this.remove(community, key);
		if (this.size >= this.options.maxEntries) this.evict(at);

		const value = load();
		const scoped = this.scopeFor(community);

		scoped.set(key, { at, value });
		this.size += 1;

		value.catch(() => {
			if (this.byCommunity.get(community)?.get(key)?.value === value) {
				this.remove(community, key);
			}
		});

		return value;
	}

	invalidate(community: string): void {
		this.drop(community);
		this.schedule(() => this.drop(community), this.options.settleMs);
	}

	private scopeFor(community: string): Map<string, Entry> {
		const existing = this.byCommunity.get(community);

		if (existing) return existing;

		const created = new Map<string, Entry>();

		this.byCommunity.set(community, created);

		return created;
	}

	private remove(community: string, key: string): void {
		const entries = this.byCommunity.get(community);

		if (!entries?.delete(key)) return;

		this.size -= 1;

		if (entries.size === 0) this.byCommunity.delete(community);
	}

	private drop(community: string): void {
		const entries = this.byCommunity.get(community);

		if (!entries) return;

		this.size -= entries.size;
		this.byCommunity.delete(community);
	}

	private evict(at: number): void {
		for (const [community, entries] of this.byCommunity) {
			for (const [key, entry] of entries) {
				if (at - entry.at >= this.options.ttlMs) this.remove(community, key);
			}
		}

		for (const community of this.byCommunity.keys()) {
			if (this.size < this.options.maxEntries) break;

			this.drop(community);
		}
	}
}
