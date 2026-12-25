const WINDOW_MS = 5_000;

export type HistoryRange = {
	oldest: string;
	newest: string;
};

type Pending = {
	range: HistoryRange;
	timer: ReturnType<typeof setTimeout>;
};

export type HistoryChanges = {
	add: (space: string, rkey: string) => void;
	close: () => void;
};

const widened = (range: HistoryRange, rkey: string): HistoryRange => {
	return {
		oldest: rkey < range.oldest ? rkey : range.oldest,
		newest: rkey > range.newest ? rkey : range.newest,
	};
};

export const createHistoryChanges = (
	publish: (space: string, range: HistoryRange) => void,
	windowMs = WINDOW_MS,
): HistoryChanges => {
	const pending = new Map<string, Pending>();
	let closed = false;

	const flush = (space: string): void => {
		const entry = pending.get(space);

		if (!entry) return;

		clearTimeout(entry.timer);
		pending.delete(space);
		publish(space, entry.range);
	};

	return {
		add: (space, rkey) => {
			if (closed) {
				publish(space, { oldest: rkey, newest: rkey });

				return;
			}

			const entry = pending.get(space);

			if (entry) {
				entry.range = widened(entry.range, rkey);

				return;
			}

			pending.set(space, {
				range: { oldest: rkey, newest: rkey },
				timer: setTimeout(() => flush(space), windowMs),
			});
		},
		close: () => {
			closed = true;

			for (const space of [...pending.keys()]) flush(space);
		},
	};
};
