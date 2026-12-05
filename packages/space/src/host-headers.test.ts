import { describe, expect, it, vi } from "vitest";
import { XrpcError } from "./errors.js";
import { type HostHeaders, sessionWithHostHeaders, withHostHeaders } from "./host-headers.js";
import type { Auth } from "./http.js";

const COMMUNITY = "did:plc:community";
const SERVICE = "https://pds.example.com";

const hostHeadersWith = (headers: Record<string, string> | undefined) => {
	return {
		headersFor: vi.fn(async () => headers),
		rateLimited: vi.fn(),
	} satisfies HostHeaders;
};

describe("withHostHeaders", () => {
	it("adds the headers to the auth", async () => {
		const hostHeaders = hostHeadersWith({ "x-ratelimit-bypass": "key" });
		const send = vi.fn(async (auth: Auth) => auth);

		const sent = await withHostHeaders(
			hostHeaders,
			COMMUNITY,
			SERVICE,
			{ kind: "bearer", token: "jwt" },
			send,
		);

		expect(sent).toEqual({
			kind: "bearer",
			token: "jwt",
			headers: { "x-ratelimit-bypass": "key" },
		});

		expect(hostHeaders.headersFor).toHaveBeenCalledWith(COMMUNITY, SERVICE);
	});

	it("leaves the auth alone without headers", async () => {
		const sent = await withHostHeaders(
			hostHeadersWith(undefined),
			COMMUNITY,
			SERVICE,
			{ kind: "none" },
			async (auth) => auth,
		);

		expect(sent).toEqual({ kind: "none" });
	});

	it("reports a 429 on a call that carried headers", async () => {
		const hostHeaders = hostHeadersWith({ "x-ratelimit-bypass": "key" });
		const limited = new XrpcError(429, "RateLimitExceeded", "slow down", "m", 30);

		await expect(
			withHostHeaders(hostHeaders, COMMUNITY, SERVICE, { kind: "none" }, async () => {
				throw limited;
			}),
		).rejects.toBe(limited);

		expect(hostHeaders.rateLimited).toHaveBeenCalledWith(COMMUNITY, SERVICE);
	});

	it("ignores other failures", async () => {
		const hostHeaders = hostHeadersWith({ "x-ratelimit-bypass": "key" });

		await expect(
			withHostHeaders(hostHeaders, COMMUNITY, SERVICE, { kind: "none" }, async () => {
				throw new XrpcError(500, "InternalServerError", "boom", "m");
			}),
		).rejects.toThrow("boom");

		expect(hostHeaders.rateLimited).not.toHaveBeenCalled();
	});
});

describe("sessionWithHostHeaders", () => {
	it("adds the headers to every call the session runs", async () => {
		const hostHeaders = hostHeadersWith({ "x-ratelimit-bypass": "key" });

		const session = sessionWithHostHeaders(
			{
				did: COMMUNITY,
				handle: "community.example.com",
				run: (call) => call({ kind: "bearer", token: "jwt" }),
			},
			SERVICE,
			hostHeaders,
		);

		const sent = await session.run(async (auth) => auth);

		expect(session.did).toBe(COMMUNITY);
		expect(sent.headers).toEqual({ "x-ratelimit-bypass": "key" });
		expect(hostHeaders.headersFor).toHaveBeenCalledWith(COMMUNITY, SERVICE);
	});
});
