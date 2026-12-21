import { lookup } from "node:dns";
import type { LookupFunction } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { unreachable } from "./local-route.js";

export type PinnedHost = {
	hostname: string;
	address: string;
};

export type OriginRoute = {
	publicUrl: string;
	originHost: string;
	retryOriginAfterMs?: number;
	now?: () => number;
	onFallback?: (error: unknown) => void;
};

const KEEP_ALIVE_MS = 60_000;
const KEEP_ALIVE_MAX_MS = 10 * 60_000;
const DEFAULT_RETRY_ORIGIN_AFTER_MS = 60_000;

const TLS_FAILURES = new Set([
	"ERR_TLS_CERT_ALTNAME_INVALID",
	"CERT_HAS_EXPIRED",
	"DEPTH_ZERO_SELF_SIGNED_CERT",
	"SELF_SIGNED_CERT_IN_CHAIN",
	"UNABLE_TO_VERIFY_LEAF_SIGNATURE",
	"UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
]);

const tlsRefused = (error: unknown): boolean => {
	if (!(error instanceof TypeError)) return false;

	const cause = error.cause as { code?: unknown } | undefined;

	return typeof cause?.code === "string" && TLS_FAILURES.has(cause.code);
};

const pinnedLookup = (pin: PinnedHost): LookupFunction => {
	return (hostname, options, callback) => {
		lookup(hostname === pin.hostname ? pin.address : hostname, options, callback);
	};
};

const requestUrl = (input: string | URL | Request): URL => {
	if (input instanceof Request) return new URL(input.url);

	return new URL(input);
};

export const keepAliveFetch = (pin?: PinnedHost): typeof globalThis.fetch => {
	const dispatcher = new Agent({
		keepAliveTimeout: KEEP_ALIVE_MS,
		keepAliveMaxTimeout: KEEP_ALIVE_MAX_MS,
		...(pin ? { connect: { lookup: pinnedLookup(pin) } } : {}),
	});

	const fetchWith = (input: string | URL | Request, init?: RequestInit) => {
		return undiciFetch(
			input as Parameters<typeof undiciFetch>[0],
			{ ...init, dispatcher } as Parameters<typeof undiciFetch>[1],
		) as unknown as Promise<Response>;
	};

	return fetchWith as typeof globalThis.fetch;
};

export const originRouteFetch = (
	route: OriginRoute,
	viaOrigin: typeof globalThis.fetch = keepAliveFetch({
		hostname: new URL(route.publicUrl).hostname,
		address: route.originHost,
	}),
	fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): typeof globalThis.fetch => {
	const publicOrigin = new URL(route.publicUrl).origin;
	const retryAfterMs = route.retryOriginAfterMs ?? DEFAULT_RETRY_ORIGIN_AFTER_MS;
	const now = route.now ?? Date.now;
	let originDownUntil = 0;

	const routed: typeof globalThis.fetch = async (input, init) => {
		if (requestUrl(input).origin !== publicOrigin) return fetchImpl(input, init);
		if (now() < originDownUntil) return fetchImpl(input, init);

		const fallback = input instanceof Request ? input.clone() : input;

		try {
			return await viaOrigin(input, init);
		} catch (error) {
			if (!(unreachable(error) || tlsRefused(error)) || init?.signal?.aborted) throw error;

			originDownUntil = now() + retryAfterMs;
			route.onFallback?.(error);

			return fetchImpl(fallback, init);
		}
	};

	return routed;
};
