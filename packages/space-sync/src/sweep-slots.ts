import type { PushOptions } from "./queue.js";

type WaitingSweep = {
	urgent: boolean;
	done: Promise<void>;
	start: () => void;
	cancel: () => void;
};

export class SweepSlots {
	private readonly waiting = new Map<string, WaitingSweep>();
	private running = 0;

	constructor(
		private readonly limit: number,
		private readonly sweep: (space: string, options: PushOptions) => Promise<void>,
		private readonly isPaused: () => boolean,
	) {}

	run(space: string, options: PushOptions): Promise<void> {
		const waiting = this.waiting.get(space);

		if (waiting) {
			waiting.urgent ||= options.urgent === true;

			return waiting.done;
		}

		if (this.running < this.limit) return this.occupy(space, options);

		return this.wait(space, options);
	}

	private wait(space: string, options: PushOptions): Promise<void> {
		const { promise, resolve, reject } = Promise.withResolvers<void>();

		const entry: WaitingSweep = {
			urgent: options.urgent === true,
			done: promise,
			start: () => void this.occupy(space, { urgent: entry.urgent }).then(resolve, reject),
			cancel: resolve,
		};

		this.waiting.set(space, entry);

		return promise;
	}

	private async occupy(space: string, options: PushOptions): Promise<void> {
		this.running += 1;

		try {
			await this.sweep(space, options);
		} finally {
			this.running -= 1;
			this.startWaiting();
		}
	}

	private startWaiting(): void {
		for (const [space, entry] of this.waiting) {
			if (this.running >= this.limit) return;

			this.waiting.delete(space);

			if (this.isPaused()) entry.cancel();
			else entry.start();
		}
	}
}
