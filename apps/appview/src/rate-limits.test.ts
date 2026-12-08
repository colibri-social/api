import type { AddressInfo } from "node:net";
import { createServer, type MethodAuthVerifier } from "@atproto/xrpc-server";
import { social } from "@colibri-social/lexicons";
import type { Request } from "express";
import { afterEach, describe, expect, it } from "vitest";
import { bypassesRateLimits, rateLimitKey, rateLimitOptions } from "./rate-limits.js";
import { publicRoute, route } from "./route.js";

type Caller = { credentials: { did: string } };

let close: (() => Promise<void>) | null = null;

afterEach(async () => {
	await close?.();
	close = null;
});

const requestWith = (headers: Record<string, string>, url = "/xrpc/test.method") => {
	return {
		headers,
		url,
		originalUrl: url,
		ip: "10.0.0.9",
		socket: { remoteAddress: "10.0.0.9" },
	} as unknown as Request;
};

const testAuth: MethodAuthVerifier<Caller> = async ({ req }) => {
	return { credentials: { did: String(req.headers["x-test-did"]) } };
};

const serve = async () => {
	const server = createServer(undefined, {
		catchall: undefined,
		rateLimits: rateLimitOptions({
			RATE_LIMIT_REQUESTS: 5,
			RATE_LIMIT_WRITES: 2,
			RATE_LIMIT_WINDOW_SECONDS: 60,
		}),
	});

	route(server, social.colibri.beta.notification.updateSeen, {
		auth: testAuth,
		handler: () => ({ encoding: "application/json" as const, body: { unread: 0 } }),
	});

	publicRoute(server, social.colibri.beta.server.listNodes, {
		handler: () => ({ encoding: "application/json" as const, body: { nodes: [] } }),
	});

	const http = server.router.listen(0);

	await new Promise((resolve) => http.once("listening", resolve));
	close = () => new Promise<void>((resolve) => http.close(() => resolve()));

	const { port } = http.address() as AddressInfo;
	const base = `http://127.0.0.1:${port}/xrpc`;

	const write = (did: string) => {
		return fetch(`${base}/social.colibri.beta.notification.updateSeen`, {
			method: "POST",
			headers: { "content-type": "application/json", "x-test-did": did },
			body: JSON.stringify({ seenAt: "2026-12-08T00:00:00.000Z" }),
		});
	};

	const read = (ip: string) => {
		return fetch(`${base}/social.colibri.beta.server.listNodes`, {
			headers: { "cf-connecting-ip": ip },
		});
	};

	return { write, read };
};

describe("rateLimitKey", () => {
	it("keys a signed-in caller by DID", () => {
		const key = rateLimitKey({
			auth: { credentials: { did: "did:plc:alice" } },
			req: requestWith({ "cf-connecting-ip": "1.2.3.4" }),
		});

		expect(key).toBe("did:did:plc:alice");
	});

	it("keys an anonymous caller by the Cloudflare client address, then the socket", () => {
		expect(
			rateLimitKey({ auth: undefined, req: requestWith({ "cf-connecting-ip": "1.2.3.4" }) }),
		).toBe("ip:1.2.3.4");

		expect(rateLimitKey({ auth: undefined, req: requestWith({}) })).toBe("ip:10.0.0.9");
	});
});

describe("bypassesRateLimits", () => {
	it("lets bridge, federation and PDS methods through and limits the rest", () => {
		for (const method of [
			"social.colibri.beta.bridge.postMessage",
			"social.colibri.beta.federation.deliverRead",
			"com.atproto.space.notifySpaceUpdate",
		]) {
			expect(bypassesRateLimits({ req: requestWith({}, `/xrpc/${method}`) })).toBe(true);
		}

		expect(
			bypassesRateLimits({
				req: requestWith({}, "/xrpc/social.colibri.beta.polyfill.applyWrites"),
			}),
		).toBe(false);
	});
});

describe("XRPC rate limits", () => {
	it("answers 429 once a caller uses up the write limit, per DID", async () => {
		const { write } = await serve();

		expect((await write("did:plc:alice")).status).toBe(200);
		expect((await write("did:plc:alice")).status).toBe(200);

		const limited = await write("did:plc:alice");

		expect(limited.status).toBe(429);
		expect(await limited.json()).toMatchObject({ error: "RateLimitExceeded" });
		expect((await write("did:plc:bob")).status).toBe(200);
	});

	it("leaves queries outside the write limit and applies the request limit", async () => {
		const { read } = await serve();

		const statuses: number[] = [];

		for (let index = 0; index < 6; index += 1) {
			statuses.push((await read("1.2.3.4")).status);
		}

		expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
		expect((await read("5.6.7.8")).status).toBe(200);
	});
});
