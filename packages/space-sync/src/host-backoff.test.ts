import { XrpcError } from "@colibri-social/space";
import { describe, expect, it } from "vitest";
import { HostBackoff, rateLimitDelayMs } from "./host-backoff.js";

const HOST = "https://pds.test";

describe("rateLimitDelayMs", () => {
	it("uses the delay the host asks for", () => {
		const error = new XrpcError(429, "RateLimitExceeded", "slow down", "m", 5);

		expect(rateLimitDelayMs(error)).toBe(5_000);
	});

	it("waits 30 seconds when the host names no delay, and at most 10 minutes", () => {
		expect(rateLimitDelayMs(new XrpcError(429, "RateLimitExceeded", "slow down", "m"))).toBe(
			30_000,
		);

		expect(rateLimitDelayMs(new XrpcError(429, "RateLimitExceeded", "slow", "m", 3_600))).toBe(
			600_000,
		);
	});

	it("ignores errors that are not rate limits", () => {
		expect(rateLimitDelayMs(new XrpcError(500, "InternalError", "boom", "m"))).toBeNull();
		expect(rateLimitDelayMs(new Error("boom"))).toBeNull();
	});
});

describe("HostBackoff", () => {
	it("reports a new backoff once and keeps the later deadline", () => {
		let now = 0;
		const backoff = new HostBackoff(() => now);

		expect(backoff.hit(HOST, 5_000)).toBe(true);
		expect(backoff.hit(HOST, 1_000)).toBe(false);
		expect(backoff.remainingMs(HOST)).toBe(5_000);

		now = 5_000;

		expect(backoff.remainingMs(HOST)).toBe(0);
		expect(backoff.hit(HOST, 1_000)).toBe(true);
	});
});
