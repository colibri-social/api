export type ExpiringMapOptions = {
	ttlMs: number;
	maxEntries: number;
	now?: () => number;
};

type Entry<V> = {
	value: V;
	expiresAt: number;
};

export class ExpiringMap<V> {
	private readonly entries = new Map<string, Entry<V>>();
	private readonly now: () => number;

	constructor(private readonly options: ExpiringMapOptions) {
		this.now = options.now ?? Date.now;
	}

	get size(): number {
		return this.entries.size;
	}

	get(key: string): V | undefined {
		const entry = this.entries.get(key);

		if (!entry) return undefined;
		if (entry.expiresAt > this.now()) return entry.value;

		this.entries.delete(key);

		return undefined;
	}

	set(key: string, value: V): void {
		this.entries.delete(key);
		this.entries.set(key, { value, expiresAt: this.now() + this.options.ttlMs });
		this.prune();
	}

	delete(key: string): void {
		this.entries.delete(key);
	}

	private prune(): void {
		const now = this.now();

		for (const [key, entry] of this.entries) {
			if (entry.expiresAt > now && this.entries.size <= this.options.maxEntries) return;

			this.entries.delete(key);
		}
	}
}
