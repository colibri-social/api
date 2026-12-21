import { XrpcError } from "@colibri-social/space";

const DEFAULT_RATE_LIMIT_MS = 30_000;
const MAX_RATE_LIMIT_MS = 10 * 60_000;

export const rateLimitDelayMs = (error: unknown): number | null => {
	if (!(error instanceof XrpcError) || !error.isRateLimited) return null;

	const requested = (error.retryAfterSeconds ?? 0) * 1000;

	return Math.min(MAX_RATE_LIMIT_MS, requested > 0 ? requested : DEFAULT_RATE_LIMIT_MS);
};

export class HostBackoff {
	private readonly until = new Map<string, number>();

	constructor(private readonly now: () => number) {}

	hit(host: string, delayMs: number): boolean {
		const started = this.remainingMs(host) === 0;
		const until = this.now() + delayMs;

		if (until > (this.until.get(host) ?? 0)) this.until.set(host, until);

		return started;
	}

	clear(): void {
		this.until.clear();
	}

	remainingMs(host: string): number {
		const until = this.until.get(host);

		if (until === undefined) return 0;

		const remaining = until - this.now();

		if (remaining > 0) return remaining;

		this.until.delete(host);

		return 0;
	}
}
