export class RecentMap<K, V> {
	private current = new Map<K, V>();
	private previous = new Map<K, V>();

	constructor(private readonly entriesPerGeneration: number) {}

	get size(): number {
		return this.current.size + this.previous.size;
	}

	get(key: K): V | undefined {
		const value = this.current.get(key);

		if (value !== undefined) return value;

		const older = this.previous.get(key);

		if (older !== undefined) this.set(key, older);

		return older;
	}

	set(key: K, value: V): void {
		if (this.current.size >= this.entriesPerGeneration) {
			this.previous = this.current;
			this.current = new Map();
		}

		this.current.set(key, value);
	}
}
