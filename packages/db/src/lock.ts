import pg from "pg";

export type AdvisoryLock = {
	readonly held: boolean;
	tryAcquire: () => Promise<boolean>;
	release: () => Promise<void>;
	onLost: (listener: (error: unknown) => void) => () => void;
};

export type LockHolder = {
	stop: () => Promise<void>;
};

export type PoolCounts = {
	total: number;
	idle: number;
	waiting: number;
};

export type LockPools = {
	poolFor: (url: string) => pg.Pool;
	counts: () => PoolCounts;
	close: () => Promise<void>;
};

export const countsOf = (pool: pg.Pool): PoolCounts => {
	return { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount };
};

export type HoldLockOptions = {
	lock: AdvisoryLock;
	retryMs?: number;
	onAcquired: () => void | Promise<void>;
	onLost: (error: unknown) => void;
	onRetryFailed?: (error: unknown) => void;
};

export const grantedLock = (): AdvisoryLock => {
	let held = false;

	return {
		get held() {
			return held;
		},
		tryAcquire: async () => {
			held = true;

			return true;
		},
		release: async () => {
			held = false;
		},
		onLost: () => {
			return () => {};
		},
	};
};

const LOCK_POOL_MAX = 32;
const LOCK_POOL_IDLE_MS = 30_000;
const LOCK_POOL_WAIT_MS = 10_000;

export const createLockPools = (): LockPools => {
	const pools = new Map<string, pg.Pool>();

	return {
		poolFor: (url) => {
			const existing = pools.get(url);

			if (existing) {
				return existing;
			}

			const pool = new pg.Pool({
				connectionString: url,
				max: LOCK_POOL_MAX,
				idleTimeoutMillis: LOCK_POOL_IDLE_MS,
				connectionTimeoutMillis: LOCK_POOL_WAIT_MS,
				allowExitOnIdle: true,
			});

			pool.on("error", () => {});
			pools.set(url, pool);

			return pool;
		},
		counts: () => {
			return [...pools.values()].map(countsOf).reduce(
				(sum, next) => ({
					total: sum.total + next.total,
					idle: sum.idle + next.idle,
					waiting: sum.waiting + next.waiting,
				}),
				{ total: 0, idle: 0, waiting: 0 },
			);
		},
		close: async () => {
			const open = [...pools.values()];

			pools.clear();

			await Promise.all(open.map((pool) => pool.end().catch(() => {})));
		},
	};
};

const sharedLockPools = createLockPools();

export const postgresAdvisoryLock = (
	url: string | (() => Promise<string>),
	key: number,
	pools: LockPools = sharedLockPools,
): AdvisoryLock => {
	const listeners = new Set<(error: unknown) => void>();
	let client: pg.PoolClient | null = null;
	let detach: (() => void) | null = null;
	let held = false;

	const lose = (error: unknown) => {
		if (!held) {
			return;
		}

		const current = client;

		held = false;
		client = null;
		detach?.();
		detach = null;
		current?.release(error instanceof Error ? error : true);

		for (const listener of listeners) {
			listener(error);
		}
	};

	const watch = (candidate: pg.PoolClient) => {
		const onError = (error: unknown) => {
			return lose(error);
		};

		const onEnd = () => {
			return lose(new Error("lock connection closed"));
		};

		candidate.on("error", onError);
		candidate.on("end", onEnd);

		return () => {
			candidate.off("error", onError);
			candidate.off("end", onEnd);
		};
	};

	return {
		get held() {
			return held;
		},
		tryAcquire: async () => {
			if (held) {
				return true;
			}

			const pool = pools.poolFor(typeof url === "string" ? url : await url());
			const candidate = await pool.connect();

			try {
				const result = await candidate.query<{ locked: boolean }>(
					"select pg_try_advisory_lock($1) as locked",
					[key],
				);

				if (!result.rows[0]?.locked) {
					candidate.release();

					return false;
				}
			} catch (error) {
				candidate.release(true);

				throw error;
			}

			detach = watch(candidate);
			client = candidate;
			held = true;

			return true;
		},
		release: async () => {
			const current = client;

			held = false;
			client = null;
			detach?.();
			detach = null;

			if (!current) {
				return;
			}

			const unlocked = await current
				.query<{ unlocked: boolean }>("select pg_advisory_unlock($1) as unlocked", [key])
				.then((result) => result.rows[0]?.unlocked === true)
				.catch(() => false);

			current.release(!unlocked);
		},
		onLost: (listener) => {
			listeners.add(listener);

			return () => listeners.delete(listener);
		},
	};
};

export const holdLock = ({
	lock,
	retryMs = 5_000,
	onAcquired,
	onLost,
	onRetryFailed,
}: HoldLockOptions): LockHolder => {
	let stopped = false;
	let timer: NodeJS.Timeout | null = null;

	const unsubscribe = lock.onLost((error) => {
		if (!stopped) {
			onLost(error);
		}
	});

	const attempt = async (): Promise<void> => {
		timer = null;

		if (stopped) {
			return;
		}

		let acquired = false;

		try {
			acquired = await lock.tryAcquire();
		} catch (error) {
			onRetryFailed?.(error);
		}

		if (acquired && stopped) {
			await lock.release();

			return;
		}

		if (acquired) {
			await onAcquired();

			return;
		}

		if (!stopped) {
			timer = setTimeout(() => void attempt(), retryMs);
			timer.unref?.();
		}
	};

	void attempt();

	return {
		stop: async () => {
			stopped = true;
			unsubscribe();

			if (timer) {
				clearTimeout(timer);
			}

			await lock.release();
		},
	};
};
