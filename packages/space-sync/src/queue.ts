export type QueueOptions = {
	concurrency: number;
	onError?: (key: string, error: unknown) => void;
};

export type PushOptions = {
	urgent?: boolean;
};

export type QueueStats = {
	pending: number;
	running: number;
	dirty: number;
};

class Lane {
	private readonly keys = new Set<string>();
	private cursor = this.keys.values();

	get size(): number {
		return this.keys.size;
	}

	has(key: string): boolean {
		return this.keys.has(key);
	}

	add(key: string): void {
		this.keys.add(key);
	}

	delete(key: string): void {
		this.keys.delete(key);
	}

	clear(): void {
		this.keys.clear();
	}

	take(): string | undefined {
		if (this.keys.size === 0) return undefined;

		let next = this.cursor.next();

		if (next.done) {
			this.cursor = this.keys.values();
			next = this.cursor.next();
		}

		if (next.done) return undefined;

		this.keys.delete(next.value);

		return next.value;
	}
}

export class KeyedWorkQueue {
	private readonly waiting = new Lane();
	private readonly urgentWaiting = new Lane();
	private readonly running = new Set<string>();
	private readonly dirty = new Set<string>();
	private readonly dirtyUrgent = new Set<string>();
	private readonly idleWaiters: Array<() => void> = [];
	private draining = false;
	private stopped = false;

	constructor(
		private readonly run: (key: string) => Promise<void>,
		private readonly options: QueueOptions,
	) {}

	get stats(): QueueStats {
		return {
			pending: this.waiting.size + this.urgentWaiting.size,
			running: this.running.size,
			dirty: this.dirty.size,
		};
	}

	push(key: string, options: PushOptions = {}): void {
		if (this.stopped) return;

		if (this.running.has(key)) {
			this.dirty.add(key);

			if (options.urgent) this.dirtyUrgent.add(key);

			return;
		}

		this.enqueue(key, options.urgent ?? false);
		this.drain();
	}

	pushAll(keys: Iterable<string>, options: PushOptions = {}): void {
		for (const key of keys) this.push(key, options);
	}

	async onIdle(): Promise<void> {
		if (this.isIdle()) return;

		await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
	}

	resume(): void {
		this.stopped = false;
	}

	stop(): void {
		this.stopped = true;
		this.waiting.clear();
		this.urgentWaiting.clear();
		this.dirty.clear();
		this.dirtyUrgent.clear();
		this.settleIfIdle();
	}

	private enqueue(key: string, urgent: boolean): void {
		if (this.urgentWaiting.has(key)) return;

		if (!urgent) {
			this.waiting.add(key);

			return;
		}

		this.waiting.delete(key);
		this.urgentWaiting.add(key);
	}

	private nextKey(): string | undefined {
		return this.urgentWaiting.take() ?? this.waiting.take();
	}

	private isIdle(): boolean {
		return this.waiting.size === 0 && this.urgentWaiting.size === 0 && this.running.size === 0;
	}

	private settleIfIdle(): void {
		if (!this.isIdle()) return;

		while (this.idleWaiters.length) this.idleWaiters.pop()?.();
	}

	private drain(): void {
		if (this.draining) return;

		this.draining = true;

		queueMicrotask(() => {
			this.draining = false;
			this.fill();
		});
	}

	private fill(): void {
		while (this.running.size < this.options.concurrency) {
			const key = this.nextKey();

			if (key === undefined) break;

			this.running.add(key);
			void this.execute(key);
		}

		this.settleIfIdle();
	}

	private async execute(key: string): Promise<void> {
		try {
			await this.run(key);
		} catch (error) {
			this.options.onError?.(key, error);
		} finally {
			const urgent = this.dirtyUrgent.delete(key);

			if (this.dirty.delete(key) && !this.stopped) this.enqueue(key, urgent);

			this.running.delete(key);
			this.fill();
		}
	}
}
