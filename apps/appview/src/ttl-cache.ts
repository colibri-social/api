type TtlCacheOptions = {
	ttlMs: number;
	maxEntries: number;
	now?: () => number;
};

export type TtlCache<T> = {
	get: (key: string, load: () => Promise<T>) => Promise<T>;
};

export const createTtlCache = <T>(options: TtlCacheOptions): TtlCache<T> => {
	const { ttlMs, maxEntries, now = Date.now } = options;
	const entries = new Map<string, { at: number; value: Promise<T> }>();

	const evict = (at: number) => {
		for (const [key, entry] of entries) {
			if (at - entry.at >= ttlMs) entries.delete(key);
		}

		for (const key of entries.keys()) {
			if (entries.size < maxEntries) break;

			entries.delete(key);
		}
	};

	return {
		get: (key, load) => {
			const at = now();
			const hit = entries.get(key);

			if (hit && at - hit.at < ttlMs) return hit.value;
			if (entries.size >= maxEntries) evict(at);

			const value = load();

			entries.delete(key);
			entries.set(key, { at, value });

			value.catch(() => {
				if (entries.get(key)?.value === value) entries.delete(key);
			});

			return value;
		},
	};
};
