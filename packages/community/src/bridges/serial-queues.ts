export class SerialQueues {
	private readonly tails = new Map<string, Promise<unknown>>();

	run<T>(key: string, task: () => Promise<T>): Promise<T> {
		const previous = this.tails.get(key) ?? Promise.resolve();
		const next = previous.then(task, task);
		const settled = next.catch(() => undefined);

		this.tails.set(key, settled);

		void settled.then(() => {
			if (this.tails.get(key) === settled) this.tails.delete(key);
		});

		return next;
	}
}
