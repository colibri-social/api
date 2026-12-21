export type Gate = {
	run: <T>(work: () => Promise<T>) => Promise<T>;
	resize: (limit: number) => void;
};

export const createGate = (initialLimit: number): Gate => {
	const waiting: (() => void)[] = [];
	let limit = initialLimit;
	let running = 0;

	const drain = () => {
		while (running < limit && waiting.length > 0) {
			running += 1;
			waiting.shift()?.();
		}
	};

	const acquire = () => {
		if (running < limit) {
			running += 1;

			return Promise.resolve();
		}

		return new Promise<void>((resolve) => waiting.push(resolve));
	};

	const release = () => {
		running -= 1;
		drain();
	};

	return {
		run: async (work) => {
			await acquire();

			try {
				return await work();
			} finally {
				release();
			}
		},
		resize: (next) => {
			limit = next;
			drain();
		},
	};
};
