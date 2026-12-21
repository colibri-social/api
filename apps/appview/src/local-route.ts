export type LocalRoute = {
	publicUrl: string;
	localUrl: string;
	retryLocalAfterMs?: number;
	now?: () => number;
	onFallback?: (error: unknown) => void;
};

const DEFAULT_RETRY_LOCAL_AFTER_MS = 60_000;

const requestUrl = (input: string | URL | Request): string => {
	if (typeof input === "string") return input;
	if (input instanceof URL) return input.href;

	return input.url;
};

const CONNECT_FAILURES = new Set([
	"ENOTFOUND",
	"EAI_AGAIN",
	"ECONNREFUSED",
	"EHOSTUNREACH",
	"ENETUNREACH",
	"UND_ERR_CONNECT_TIMEOUT",
]);

export const unreachable = (error: unknown): boolean => {
	if (!(error instanceof TypeError)) return false;

	const cause = error.cause as { code?: unknown } | undefined;

	return typeof cause?.code === "string" && CONNECT_FAILURES.has(cause.code);
};

export const localRouteFetch = (
	route: LocalRoute,
	fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): typeof globalThis.fetch => {
	const publicOrigin = new URL(route.publicUrl).origin;
	const local = new URL(route.localUrl);
	const retryAfterMs = route.retryLocalAfterMs ?? DEFAULT_RETRY_LOCAL_AFTER_MS;
	const now = route.now ?? Date.now;
	let localDownUntil = 0;

	const toLocal = (input: string | URL | Request): string | URL | Request => {
		const target = new URL(requestUrl(input));

		target.protocol = local.protocol;
		target.host = local.host;

		return input instanceof Request ? new Request(target, input) : target;
	};

	const routed: typeof globalThis.fetch = async (input, init) => {
		if (new URL(requestUrl(input)).origin !== publicOrigin) return fetchImpl(input, init);
		if (now() < localDownUntil) return fetchImpl(input, init);

		const fallback = input instanceof Request ? input.clone() : input;

		try {
			return await fetchImpl(toLocal(input), init);
		} catch (error) {
			if (!unreachable(error) || init?.signal?.aborted) throw error;

			localDownUntil = now() + retryAfterMs;
			route.onFallback?.(error);

			return fetchImpl(fallback, init);
		}
	};

	return routed;
};
