import type { BaseContext } from "../context-base.js";
import { accountsOn } from "./accounts.js";
import { BLOCKLIST_RELOAD_MS } from "./blocklist.js";
import { hideAccounts, type RecordsContext, showAccounts } from "./records.js";
import { type BlockedHostRow, createBlockedHostStore } from "./store.js";

export type EnforcerContext = RecordsContext &
	Pick<BaseContext, "blocklist" | "identity" | "config">;

export type EnforcerOptions = {
	settleMs?: number;
	intervalMs?: number;
};

const SETTLE_MS = 2_000;
const EXPIRY_GRACE_MS = 2 * BLOCKLIST_RELOAD_MS;

const hostsOf = (rows: readonly BlockedHostRow[]): Set<string> => {
	return new Set(rows.map(({ host }) => host));
};

export class BlocklistEnforcer {
	private readonly store;
	private timer: NodeJS.Timeout | null = null;
	private interval: NodeJS.Timeout | null = null;
	private work: Promise<void> = Promise.resolve();

	constructor(
		private readonly ctx: EnforcerContext,
		private readonly options: EnforcerOptions = {},
	) {
		this.store = createBlockedHostStore(ctx.database);
	}

	start(): void {
		if (this.interval) return;

		this.interval = setInterval(
			() => void this.run(),
			this.options.intervalMs ?? BLOCKLIST_RELOAD_MS,
		);

		this.interval.unref();
		this.schedule();
	}

	schedule(): void {
		if (this.timer) return;

		this.timer = setTimeout(() => {
			this.timer = null;
			void this.run();
		}, this.options.settleMs ?? SETTLE_MS);

		this.timer.unref();
	}

	async stop(): Promise<void> {
		if (this.interval) clearInterval(this.interval);
		if (this.timer) clearTimeout(this.timer);

		this.interval = null;
		this.timer = null;
		await this.work;
	}

	run(): Promise<void> {
		this.work = this.work
			.then(() => this.enforce())
			.catch((error: unknown) => {
				this.ctx.log.warn({ err: error }, "blocklist.enforceFailed");
			});

		return this.work;
	}

	async identityChanged(did: string, previousPds: string): Promise<void> {
		const { blocklist, identity } = this.ctx;

		if (!blocklist || blocklist.size === 0) return;

		const current = await identity.resolveDid(did, true).catch(() => null);

		if (!current?.pds) return;

		const before = await blocklist.isHostBlocked(previousPds);
		const after = await blocklist.isHostBlocked(current.pds);

		if (after && !before) await hideAccounts(this.ctx, [did]);
		if (before && !after) await showAccounts(this.ctx, [did]);
	}

	private isLifted(row: BlockedHostRow): boolean {
		if (row.source !== this.ctx.blocklist?.source || row.unblockedAt) return true;
		if (this.ctx.blocklist.isProtected(row.host)) return true;
		if (!row.expiresAt) return false;

		return Date.parse(row.expiresAt) + EXPIRY_GRACE_MS < Date.now();
	}

	private async enforce(): Promise<void> {
		const rows = await this.store.rows();
		const lifted = rows.filter((row) => this.isLifted(row));
		const fresh = rows.filter((row) => !row.purgedAt && !lifted.includes(row));

		if (lifted.length + fresh.length === 0) return;

		await this.ctx.blocklist?.reload();

		if (fresh.length > 0) {
			const accounts = await accountsOn(this.ctx, hostsOf(fresh));

			await hideAccounts(this.ctx, accounts);

			for (const row of fresh) await this.store.markPurged(row);

			this.ctx.log.info({ hosts: fresh.length, accounts: accounts.length }, "blocklist.purged");
		}

		if (lifted.length > 0) {
			const accounts = await accountsOn(this.ctx, hostsOf(lifted));

			await showAccounts(this.ctx, accounts);

			for (const row of lifted) await this.store.remove(row);

			this.ctx.log.info({ hosts: lifted.length, accounts: accounts.length }, "blocklist.lifted");
		}
	}
}
