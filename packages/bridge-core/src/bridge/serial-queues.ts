export class SerialQueues {
	private readonly tails = new Map<string, Promise<void>>();

	run(key: string, task: () => Promise<void>): Promise<void> {
		const next = (this.tails.get(key) ?? Promise.resolve()).then(task, task);
		const settled = next.catch(() => undefined);

		this.tails.set(key, settled);

		void settled.then(() => {
			if (this.tails.get(key) === settled) this.tails.delete(key);
		});

		return settled;
	}

	async drain(): Promise<void> {
		await Promise.all([...this.tails.values()]);
	}
}
