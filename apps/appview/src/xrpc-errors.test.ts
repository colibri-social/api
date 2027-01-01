import type { AddressInfo } from "node:net";
import { OAuthResolverError } from "@atproto/oauth-client-node";
import { createServer, InvalidRequestError } from "@atproto/xrpc-server";
import { XrpcError } from "@colibri-social/space";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toXrpcError } from "./errors.js";
import { RetryLaterError, respondWithError } from "./xrpc-errors.js";

let close: (() => Promise<void>) | null = null;

afterEach(async () => {
	await close?.();
	close = null;
	vi.restoreAllMocks();
});

const serve = async () => {
	const log = { error: vi.fn(), warn: vi.fn() };
	const server = createServer(undefined, { catchall: undefined });
	const app = server.routes;

	app.get("/xrpc/test.notFound", (_req, _res, next) => {
		next(new InvalidRequestError("no community exists at that identifier", "CommunityNotFound"));
	});

	app.get("/xrpc/test.crashes", (_req, _res, next) => {
		next(new Error("database went away"));
	});

	app.get("/xrpc/test.clientAborted", (_req, _res, next) => {
		next(Object.assign(new Error("aborted"), { code: "ECONNRESET" }));
	});

	app.get("/xrpc/test.upstreamLimited", (_req, _res, next) => {
		next(new XrpcError(429, "RateLimitExceeded", "Rate Limit Exceeded", "putRecord", 42));
	});

	app.get("/xrpc/test.upstreamSlow", (_req, _res, next) => {
		next(new XrpcError(504, "UpstreamTimeout", "the upstream did not answer in time", "putRecord"));
	});

	app.get("/xrpc/test.blobMissing", (_req, _res, next) => {
		next(new XrpcError(400, "InvalidRequest", "Could not find blob: bafkreiabc", "putRecord"));
	});

	app.get("/xrpc/test.blobTooLarge", (_req, _res, next) => {
		next(new XrpcError(413, "UpstreamFailure", "request entity too large", "uploadBlob"));
	});

	app.get("/xrpc/test.uriRefused/:field", (req, _res, next) => {
		const message = `Invalid field '${req.params.field}': invalid format: AtUri`;

		next(new XrpcError(400, "InvalidRequest", message, "putRecord"));
	});

	app.get("/xrpc/test.upstreamDown", (_req, _res, next) => {
		next(new XrpcError(502, "UpstreamFailure", "Bad Gateway", "putRecord"));
	});

	app.get("/xrpc/test.upstreamStatus/:status", (req, _res, next) => {
		next(new XrpcError(Number(req.params.status), "UpstreamFailure", "refused", "putRecord"));
	});

	app.get("/xrpc/test.translatedStatus/:status", (req, _res, next) => {
		const failure = new XrpcError(
			Number(req.params.status),
			"UpstreamFailure",
			"refused",
			"putRecord",
		);

		next(toXrpcError(failure));
	});

	app.get("/xrpc/test.oauthServerDown", (_req, _res, next) => {
		next(
			new OAuthResolverError(
				"Failed to resolve OAuth server metadata for issuer: https://pds.example.com",
			),
		);
	});

	app.get("/xrpc/test.retryLater", (_req, _res, next) => {
		next(new RetryLaterError("slow down", "RateLimited", 7.2));
	});

	app.use(respondWithError(log));

	const http = server.router.listen(0);

	await new Promise((resolve) => http.once("listening", resolve));
	close = () => new Promise<void>((resolve) => http.close(() => resolve()));

	const { port } = http.address() as AddressInfo;

	return { log, request: (path: string) => fetch(`http://127.0.0.1:${port}${path}`) };
};

describe("respondWithError", () => {
	it("answers a client error without reaching the library's error middleware", async () => {
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		const { log, request } = await serve();

		const response = await request("/xrpc/test.notFound");

		expect(response.status).toBe(400);

		expect(await response.json()).toEqual({
			error: "CommunityNotFound",
			message: "no community exists at that identifier",
		});

		expect(consoleError).not.toHaveBeenCalled();
		expect(log.error).not.toHaveBeenCalled();
	});

	it("logs a server error once and hides its message from the client", async () => {
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		const { log, request } = await serve();

		const response = await request("/xrpc/test.crashes");

		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({ error: "InternalServerError" });
		expect(consoleError).not.toHaveBeenCalled();
		expect(log.error).toHaveBeenCalledOnce();

		expect(log.error).toHaveBeenCalledWith(
			expect.objectContaining({ status: 500, reason: "database went away" }),
			"route.unhandled",
		);
	});

	it("doesn't log a request the client hung up on", async () => {
		const { log, request } = await serve();

		const response = await request("/xrpc/test.clientAborted");

		expect(response.status).toBe(500);
		expect(log.error).not.toHaveBeenCalled();
	});

	it("answers an upstream rate limit as 429 with its retry hint", async () => {
		const { log, request } = await serve();

		const response = await request("/xrpc/test.upstreamLimited");

		expect(response.status).toBe(429);
		expect(response.headers.get("retry-after")).toBe("42");
		expect(await response.json()).toMatchObject({ error: "RateLimitExceeded" });
		expect(log.error).not.toHaveBeenCalled();

		expect(log.warn).toHaveBeenCalledWith(
			{ method: "putRecord", retryAfterSeconds: 42 },
			"route.upstreamRateLimited",
		);
	});

	it("answers an upstream timeout as 504 without reporting it", async () => {
		const { log, request } = await serve();

		const response = await request("/xrpc/test.upstreamSlow");

		expect(response.status).toBe(504);
		expect(await response.json()).toMatchObject({ error: "UpstreamTimeout" });
		expect(log.error).not.toHaveBeenCalled();
		expect(log.warn).toHaveBeenCalledWith({ method: "putRecord" }, "route.upstreamTimeout");
	});

	it("answers a missing upstream blob as a 400 BlobNotFound", async () => {
		const { log, request } = await serve();

		const response = await request("/xrpc/test.blobMissing");

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "BlobNotFound" });
		expect(log.error).not.toHaveBeenCalled();
	});

	it("answers a blob the upstream rejects as too large with a 400 BlobTooLarge", async () => {
		const { log, request } = await serve();

		const response = await request("/xrpc/test.blobTooLarge");

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "BlobTooLarge" });
		expect(log.error).not.toHaveBeenCalled();
	});

	it.each(["uri", "parentUri"])("answers a %s the upstream refuses as a 400", async (field) => {
		const { log, request } = await serve();

		const response = await request(`/xrpc/test.uriRefused/${field}`);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "UpstreamRefusedRecord" });
		expect(log.error).not.toHaveBeenCalled();

		expect(log.warn).toHaveBeenCalledWith(
			expect.objectContaining({ method: "putRecord" }),
			"route.upstreamRefusedRecord",
		);
	});

	it("still reports another field the upstream refuses", async () => {
		const { log, request } = await serve();

		const response = await request("/xrpc/test.uriRefused/emoji");

		expect(response.status).toBe(500);
		expect(log.error).toHaveBeenCalledOnce();
	});

	it("answers a failing upstream as 502 without reporting it", async () => {
		const { log, request } = await serve();

		const response = await request("/xrpc/test.upstreamDown");

		expect(response.status).toBe(502);
		expect(await response.json()).toMatchObject({ error: "UpstreamFailure" });
		expect(log.error).not.toHaveBeenCalled();

		expect(log.warn).toHaveBeenCalledWith(
			expect.objectContaining({ method: "putRecord" }),
			"route.upstreamFailure",
		);
	});

	it.each([
		"upstreamStatus/500",
		"upstreamStatus/503",
		"upstreamStatus/522",
		"translatedStatus/500",
		"translatedStatus/503",
		"translatedStatus/522",
	])("answers %s as 502 without reporting it", async (route) => {
		const { log, request } = await serve();

		const response = await request(`/xrpc/test.${route}`);

		expect(response.status).toBe(502);
		expect(await response.json()).toMatchObject({ error: "UpstreamFailure" });
		expect(log.error).not.toHaveBeenCalled();

		expect(log.warn).toHaveBeenCalledWith(
			{ method: "putRecord", reason: "refused" },
			"route.upstreamFailure",
		);
	});

	it.each(["upstreamStatus/400", "translatedStatus/400"])("still reports %s", async (route) => {
		const { log, request } = await serve();

		await request(`/xrpc/test.${route}`);

		expect(log.error).toHaveBeenCalledOnce();
	});

	it("answers an unreachable OAuth server as 502 without reporting it", async () => {
		const { log, request } = await serve();

		const response = await request("/xrpc/test.oauthServerDown");

		expect(response.status).toBe(502);
		expect(await response.json()).toMatchObject({ error: "UpstreamFailure" });
		expect(log.error).not.toHaveBeenCalled();
		expect(log.warn).toHaveBeenCalledOnce();
	});

	it("rounds the retry hint of a retry-later error up", async () => {
		const { request } = await serve();

		const response = await request("/xrpc/test.retryLater");

		expect(response.status).toBe(429);
		expect(response.headers.get("retry-after")).toBe("8");
		expect(await response.json()).toEqual({ error: "RateLimited", message: "slow down" });
	});
});
