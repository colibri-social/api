import { switchesPrimary } from "@colibri-social/appview-db";

const SAVE_RETRY_MS = 500;
const SAVE_WAIT_MS = 3 * 60_000;

export type SaveRetryOptions = {
	retryMs?: number;
	waitMs?: number;
};

export class HostRefreshPaused extends Error {
	constructor() {
		super("host session refreshes are paused until the primary database is confirmed");

		this.name = "HostRefreshPaused";
	}
}

const isTokenRefresh = async (input: Parameters<typeof fetch>[0]): Promise<boolean> => {
	if (!(input instanceof Request) || input.method !== "POST") return false;

	const type = input.headers.get("content-type") ?? "";

	if (!type.includes("application/x-www-form-urlencoded")) return false;

	const form = new URLSearchParams(await input.clone().text());

	return form.get("grant_type") === "refresh_token";
};

export const guardedRefreshFetch = (
	mayRefresh: () => Promise<boolean>,
	send: typeof fetch = globalThis.fetch,
): typeof fetch => {
	return async (input, init) => {
		if ((await isTokenRefresh(input)) && !(await mayRefresh().catch(() => false))) {
			throw new HostRefreshPaused();
		}

		return send(input, init);
	};
};

const causedByPrimarySwitch = (error: unknown): boolean => {
	if (switchesPrimary(error)) return true;

	return error instanceof Error && error.cause !== undefined
		? causedByPrimarySwitch(error.cause)
		: false;
};

export const saveThroughSwitch = async (
	save: () => Promise<void>,
	options: SaveRetryOptions = {},
): Promise<void> => {
	const deadline = Date.now() + (options.waitMs ?? SAVE_WAIT_MS);

	while (true) {
		try {
			return await save();
		} catch (error) {
			if (!causedByPrimarySwitch(error) || Date.now() >= deadline) throw error;
		}

		await new Promise((resolve) => setTimeout(resolve, options.retryMs ?? SAVE_RETRY_MS));
	}
};
