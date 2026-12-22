import type { EngineLog, SyncEngineOptions } from "./engine-options.js";
import { HostBackoff } from "./host-backoff.js";

export class RepoHosts {
	private readonly parkedHosts = new Set<string>();

	readonly backoff: HostBackoff;

	constructor(
		private readonly options: Pick<SyncEngineOptions, "store" | "hosts">,
		private readonly log: EngineLog,
		now: () => Date,
	) {
		this.backoff = new HostBackoff(() => now().getTime());
	}

	async notified(author: string): Promise<void> {
		if (this.parkedHosts.size === 0) return;

		const host = await this.hostOf(author);

		if (host === null || !this.parkedHosts.has(host)) return;

		this.parkedHosts.delete(host);

		await this.options.store
			.unparkHost?.(host)
			.catch((error: unknown) => this.log("unparkHost.failed", { host, error }));

		this.log("host.unparked", { host, reason: "notified" });
	}

	async load(): Promise<void> {
		if (!this.options.store.listParkedHosts) return;

		const hosts = await this.options.store.listParkedHosts().catch((error: unknown) => {
			this.log("listParkedHosts.failed", { error });

			return null;
		});

		if (hosts === null) return;

		this.parkedHosts.clear();

		for (const host of hosts) this.parkedHosts.add(host);
	}

	async hostOf(author: string): Promise<string | null> {
		return this.options.hosts.hostFor(author).catch(() => null);
	}

	async backoffMs(author: string): Promise<number> {
		const host = await this.hostOf(author);

		return host === null ? 0 : this.backoff.remainingMs(host);
	}

	async isParked(author: string): Promise<boolean> {
		if (this.parkedHosts.size === 0) return false;

		const host = await this.hostOf(author);

		return host !== null && this.parkedHosts.has(host);
	}

	async park(space: string, author: string, reason: string, error: unknown): Promise<void> {
		const host = await this.hostOf(author);

		if (host === null || this.parkedHosts.has(host)) return;

		this.parkedHosts.add(host);

		const lastError = error instanceof Error ? error.message : String(error);

		await this.options.store
			.parkHost?.(host, reason, lastError)
			.catch((cause: unknown) => this.log("parkHost.failed", { host, error: cause }));

		this.log("host.parked", { host, reason, space, author, error });
	}
}
