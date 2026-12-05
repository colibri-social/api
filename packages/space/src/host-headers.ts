import { XrpcError } from "./errors.js";
import type { Auth } from "./http.js";
import type { HostSession } from "./session.js";

export type HostHeaders = {
	headersFor(community: string, service: string): Promise<Record<string, string> | undefined>;
	rateLimited(community: string, service: string): void;
};

export const withHostHeaders = async <T>(
	hostHeaders: HostHeaders | undefined,
	community: string,
	service: string,
	auth: Auth,
	send: (auth: Auth) => Promise<T>,
): Promise<T> => {
	const headers = await hostHeaders?.headersFor(community, service);

	if (!hostHeaders || !headers) return send(auth);

	try {
		return await send({ ...auth, headers: { ...auth.headers, ...headers } });
	} catch (error) {
		if (error instanceof XrpcError && error.status === 429) {
			hostHeaders.rateLimited(community, service);
		}

		throw error;
	}
};

export const sessionWithHostHeaders = (
	session: HostSession,
	service: string,
	hostHeaders: HostHeaders,
): HostSession => {
	return {
		get did() {
			return session.did;
		},
		get handle() {
			return session.handle;
		},
		run: (call) =>
			session.run((auth) => withHostHeaders(hostHeaders, session.did, service, auth, call)),
	};
};
