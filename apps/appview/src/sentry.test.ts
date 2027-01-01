import { XrpcError } from "@colibri-social/space";
import { describe, expect, it } from "vitest";
import { isClientAbort, keepsTransaction, skipsTracing, upstreamTags } from "./sentry.js";

const transaction = (seconds: number, code?: number, status?: string) => {
	return {
		start_timestamp: 100,
		timestamp: 100 + seconds,
		contexts: {
			trace: {
				...(status ? { status } : {}),
				data: code === undefined ? {} : { "http.response.status_code": code },
			},
		},
	};
};

describe("skipsTracing", () => {
	it("never traces the health check", () => {
		expect(skipsTracing("GET /health")).toBe(true);
		expect(skipsTracing("GET", { "url.path": "/health" })).toBe(true);
		expect(skipsTracing("POST /xrpc/social.colibri.beta.channel.sendMessage")).toBe(false);
	});
});

describe("keepsTransaction", () => {
	it("keeps slow and failed requests and samples the rest", () => {
		expect(keepsTransaction(transaction(1.2, 200), 0.1, () => 0.99)).toBe(true);
		expect(keepsTransaction(transaction(0.05, 502), 0.1, () => 0.99)).toBe(true);

		expect(keepsTransaction(transaction(0.05, undefined, "internal_error"), 0.1, () => 0.99)).toBe(
			true,
		);

		expect(keepsTransaction(transaction(0.05, 404, "not_found"), 0.1, () => 0.99)).toBe(false);
		expect(keepsTransaction(transaction(0.05, 200), 0.1, () => 0.05)).toBe(true);
		expect(keepsTransaction(transaction(0.05, 200), 0.1, () => 0.5)).toBe(false);
	});
});

describe("isClientAbort", () => {
	it("matches the error Node raises when a client drops a request", () => {
		const error = Object.assign(new Error("aborted"), { code: "ECONNRESET" });

		expect(isClientAbort(error)).toBe(true);
	});

	it("leaves other errors alone", () => {
		const reset = Object.assign(new Error("socket hang up"), {
			code: "ECONNRESET",
		});

		expect(isClientAbort(new Error("aborted"))).toBe(false);
		expect(isClientAbort(reset)).toBe(false);
		expect(isClientAbort(undefined)).toBe(false);
	});
});

describe("upstreamTags", () => {
	const upstream = new XrpcError(400, "InvalidRequest", "refused", "putRecord");

	const tags = {
		"upstream.status": 400,
		"upstream.code": "InvalidRequest",
		"upstream.method": "putRecord",
	};

	it("names the upstream answer behind an error", () => {
		expect(upstreamTags(upstream)).toEqual(tags);
		expect(upstreamTags(new Error("failed", { cause: upstream }))).toEqual(tags);
	});

	it("is empty for an error of our own", () => {
		expect(upstreamTags(new Error("database went away"))).toEqual({});
	});
});
