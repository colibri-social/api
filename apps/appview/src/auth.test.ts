import { ServiceAuthError } from "@colibri-social/identity";
import { describe, expect, it, vi } from "vitest";
import { authVerifiers, mayActFor } from "./auth.js";
import type { AppContext } from "./context.js";

const ensure = vi.fn(async (_did: string) => {});

vi.mock("./default-community.js", () => ({
	createDefaultCommunity: () => ({ ensure }),
}));

const NS = "social.colibri.beta";
const USER = "did:plc:userxxxxxxxxxxxxxxxxxxxxxx";

describe("mayActFor", () => {
	it("accepts forwarded methods and the migration start", () => {
		expect(mayActFor(`${NS}.community.join`)).toBe(true);
		expect(mayActFor(`${NS}.channel.listMessages`)).toBe(true);
		expect(mayActFor(`${NS}.polyfill.beginMigration`)).toBe(true);
	});

	it("refuses local and unknown methods", () => {
		expect(mayActFor(`${NS}.actor.getPreferences`)).toBe(false);
		expect(mayActFor(`${NS}.notification.listNotifications`)).toBe(false);
		expect(mayActFor(`${NS}.bridge.register`)).toBe(false);
		expect(mayActFor("com.example.unknown")).toBe(false);
		expect(mayActFor(null)).toBe(false);
	});
});

describe("authVerifiers", () => {
	it("refuses an acting-for request on a method that's never forwarded", async () => {
		const verifiers = authVerifiers({} as AppContext);

		const request = {
			req: {
				url: `/xrpc/${NS}.actor.getPreferences`,
				headers: {
					authorization: "Bearer peer-token",
					"colibri-acting-for": USER,
				},
			},
		};

		await expect(verifiers.required(request as never)).rejects.toMatchObject({
			customErrorName: "ActingForNotAllowed",
		});
	});

	it("tells an account on a blocked PDS why it is refused", async () => {
		const verifiers = authVerifiers({
			config: {},
			serviceAuth: {
				verify: async () => {
					throw new ServiceAuthError("blockedHost", "blocked here");
				},
			},
			log: { error: () => {} },
		} as unknown as AppContext);

		const request = {
			req: {
				url: `/xrpc/${NS}.actor.getPreferences`,
				headers: { authorization: "Bearer user-token" },
			},
		};

		await expect(verifiers.required(request as never)).rejects.toMatchObject({
			customErrorName: "PdsBlocked",
		});
	});

	it("asks to join the default community for a user's own request", async () => {
		ensure.mockClear();

		const verifiers = authVerifiers({
			config: { DEFAULT_COMMUNITY_DID: "did:plc:playgroundxxxxxxxxxxxxxxxxxx" },
			serviceAuth: { verify: async () => ({ did: USER, lxm: null }) },
			log: { error: () => {} },
		} as unknown as AppContext);

		const request = {
			req: {
				url: `/xrpc/${NS}.actor.getPreferences`,
				headers: { authorization: "Bearer user-token" },
			},
		};

		await verifiers.required(request as never);

		expect(ensure).toHaveBeenCalledTimes(1);
		expect(ensure).toHaveBeenCalledWith(USER);
	});

	it("skips the default community when none is configured", async () => {
		ensure.mockClear();

		const verifiers = authVerifiers({
			config: {},
			serviceAuth: { verify: async () => ({ did: USER, lxm: null }) },
			log: { error: () => {} },
		} as unknown as AppContext);

		const request = {
			req: {
				url: `/xrpc/${NS}.actor.getPreferences`,
				headers: { authorization: "Bearer user-token" },
			},
		};

		await verifiers.required(request as never);

		expect(ensure).not.toHaveBeenCalled();
	});
});
