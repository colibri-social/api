const MISS_TTL_MS = 5 * 60 * 1000;
const MISSES_MAX = 10_000;
const REFRESH_CONCURRENCY = 4;
const REFRESH_QUEUE_MAX = 500;

const misses = new Map<string, number>();
const refreshing = new Set<string>();
const queue: (() => Promise<void>)[] = [];
let running = 0;

export const recentlyMissed = (did: string): boolean => {
	const at = misses.get(did);

	if (at === undefined) return false;
	if (Date.now() - at < MISS_TTL_MS) return true;

	misses.delete(did);

	return false;
};

export const noteMiss = (did: string): void => {
	misses.delete(did);
	misses.set(did, Date.now());

	const oldest = misses.keys().next().value;

	if (misses.size > MISSES_MAX && oldest !== undefined) misses.delete(oldest);
};

export const clearMiss = (did: string): void => {
	misses.delete(did);
};

export const forgetProfileMisses = (): void => {
	misses.clear();
};

const drain = (): void => {
	while (running < REFRESH_CONCURRENCY) {
		const next = queue.shift();

		if (!next) return;

		running += 1;

		void next().finally(() => {
			running -= 1;
			drain();
		});
	}
};

export const queueRefresh = (did: string, refresh: () => Promise<void>): void => {
	if (refreshing.has(did) || queue.length >= REFRESH_QUEUE_MAX) return;

	refreshing.add(did);
	queue.push(() => refresh().finally(() => refreshing.delete(did)));
	drain();
};
