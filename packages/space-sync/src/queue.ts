const BACKGROUND_SHARE = 0.25;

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
	private readonly backgroundWaiting = new Lane();
	private readonly running = new Set<string>();
	private readonly backgroundRunning = new Set<string>();
	private readonly dirty = new Set<string>();
	private readonly dirtyUrgent = new Set<string>();
	private readonly idleWaiters: Array<() => void> = [];
	private readonly backgroundLimit: number;
	private draining = false;
	private stopped = false;

	constructor(
		private readonly run: (key: string) => Promise<void>,
		private readonly options: QueueOptions,
	) {
		this.backgroundLimit = Math.max(1, Math.floor(options.concurrency * BACKGROUND_SHARE));
	}

	get stats(): QueueStats {
		return {
			pending: this.pending,
			running: this.running.size,
			dirty: this.dirty.size,
		};
	}

	private get pending(): number {
		return this.urgentWaiting.size + this.waiting.size + this.backgroundWaiting.size;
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

	pushAllInBackground(keys: Iterable<string>): void {
		if (this.stopped) return;

		for (const key of keys) {
			if (this.running.has(key) || this.urgentWaiting.has(key) || this.waiting.has(key)) continue;

			this.backgroundWaiting.add(key);
		}

		this.drain();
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
		this.backgroundWaiting.clear();
		this.dirty.clear();
		this.dirtyUrgent.clear();
		this.settleIfIdle();
	}

	private enqueue(key: string, urgent: boolean): void {
		if (this.urgentWaiting.has(key)) return;

		this.backgroundWaiting.delete(key);

		if (!urgent) {
			this.waiting.add(key);

			return;
		}

		this.waiting.delete(key);
		this.urgentWaiting.add(key);
	}

	private nextKey(): string | undefined {
		return this.urgentWaiting.take() ?? this.waiting.take() ?? this.nextBackgroundKey();
	}

	private nextBackgroundKey(): string | undefined {
		if (this.backgroundRunning.size >= this.backgroundLimit) return undefined;

		const key = this.backgroundWaiting.take();

		if (key !== undefined) this.backgroundRunning.add(key);

		return key;
	}

	private isIdle(): boolean {
		return this.pending === 0 && this.running.size === 0;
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
			this.backgroundRunning.delete(key);
			this.fill();
		}
	}
}
