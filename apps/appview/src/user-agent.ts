import { resolveVersion } from "./version.js";

const USER_AGENT = "user-agent";

const headersOf = (input: string | URL | Request, init?: RequestInit): Headers => {
	if (init?.headers) return new Headers(init.headers);

	return new Headers(input instanceof Request ? input.headers : undefined);
};

export const appviewUserAgent = (publicUrl: string): string => {
	return `colibri-appview/${resolveVersion()} (+${publicUrl.replace(/\/$/, "")})`;
};

export const withUserAgent = (
	send: typeof globalThis.fetch,
	userAgent: string,
): typeof globalThis.fetch => {
	return (input, init) => {
		const headers = headersOf(input, init);

		if (!headers.has(USER_AGENT)) headers.set(USER_AGENT, userAgent);

		return send(input, { ...init, headers });
	};
};

export const installUserAgent = (userAgent: string): void => {
	globalThis.fetch = withUserAgent(globalThis.fetch, userAgent);
};
