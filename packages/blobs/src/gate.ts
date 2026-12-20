export type Gate = {
	run: <T>(work: () => Promise<T>) => Promise<T>;
};

export const createGate = (limit: number): Gate => {
	const waiting: (() => void)[] = [];
	let running = 0;

	const acquire = () => {
		if (running < limit) {
			running += 1;

			return Promise.resolve();
		}

		return new Promise<void>((resolve) => waiting.push(resolve));
	};

	const release = () => {
		const next = waiting.shift();

		if (next) next();
		else running -= 1;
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
	};
};
