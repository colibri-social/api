import { IdentityResolutionError, MissingPdsError } from "./errors.js";

const HTTP_GONE = 410;
const MAX_ENTRIES = 50_000;

export const isUnanswered = (error: unknown): boolean => {
	if (!(error instanceof IdentityResolutionError)) return false;
	if (error instanceof MissingPdsError || error.cause === undefined) return false;

	return (error.cause as { status?: unknown } | null)?.status !== HTTP_GONE;
};

export class FailedLookups {
	private readonly failedAt = new Map<string, number>();

	constructor(private readonly retryAfterMs: number) {}

	add(did: string): void {
		this.failedAt.delete(did);
		this.failedAt.set(did, Date.now());

		const oldest = this.failedAt.keys().next().value;

		if (this.failedAt.size > MAX_ENTRIES && oldest !== undefined) this.failedAt.delete(oldest);
	}

	has(did: string): boolean {
		const at = this.failedAt.get(did);

		if (at === undefined) return false;
		if (Date.now() - at < this.retryAfterMs) return true;

		this.failedAt.delete(did);

		return false;
	}
}
