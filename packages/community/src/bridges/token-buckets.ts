import type { RateLimit } from "./types.js";

const UNREFILLED_WAIT_SECONDS = 60;

export class TokenBuckets {
	private readonly buckets = new Map<string, { tokens: number; updatedAt: number }>();

	constructor(private readonly limit: RateLimit) {}

	take(key: string, now: number, cost = 1): number {
		const bucket = this.buckets.get(key) ?? { tokens: this.limit.capacity, updatedAt: now };

		const refilled = Math.min(
			this.limit.capacity,
			bucket.tokens + ((now - bucket.updatedAt) / 1000) * this.limit.refillPerSecond,
		);

		const needed = Math.min(cost, this.limit.capacity);
		const allowed = refilled >= needed;

		this.buckets.set(key, { tokens: allowed ? refilled - needed : refilled, updatedAt: now });

		if (allowed) return 0;
		if (this.limit.refillPerSecond <= 0) return UNREFILLED_WAIT_SECONDS;

		return Math.ceil((needed - refilled) / this.limit.refillPerSecond);
	}
}
