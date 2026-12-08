import type { BurstHit, RecordRef } from "@colibri-social/projections";
import { describe, expect, it, vi } from "vitest";
import { RateLimitReporter } from "./rate-limit-report.js";

const SPACE = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkchannel1";

const REF: RecordRef = {
	space: {
		uri: SPACE,
		authority: "did:plc:community",
		spaceType: "social.colibri.beta.channel.text",
		skey: "3lkchannel1",
		community: "did:plc:community",
	},
	author: "did:plc:spammer",
	collection: "social.colibri.beta.message",
	rkey: "3mry5ybrkzc22",
	cid: "bafytest",
};

const HIT: BurstHit = {
	scope: "channel",
	windowMs: 1000,
	limit: 5,
	freesAt: 0,
};

describe("RateLimitReporter", () => {
	it("logs the author and tells their own sockets about a record dropped at sync", () => {
		const warn = vi.fn();
		const toUser = vi.fn();
		const reporter = new RateLimitReporter({ warn } as never);

		reporter.attach({ toUser });
		reporter.report(REF, HIT, "sync");

		expect(warn).toHaveBeenCalledWith(
			expect.objectContaining({
				author: "did:plc:spammer",
				community: "did:plc:community",
				scope: "channel",
				source: "sync",
			}),
			"record.rateLimited",
		);

		expect(toUser).toHaveBeenCalledWith("did:plc:spammer", {
			$type: "social.colibri.beta.sync.defs#rateLimited",
			space: SPACE,
			collection: "social.colibri.beta.message",
			rkey: "3mry5ybrkzc22",
			scope: "channel",
			windowMs: 1000,
			limit: 5,
		});
	});

	it("only logs a polyfill refusal, which the caller already got as a 429", () => {
		const warn = vi.fn();
		const toUser = vi.fn();
		const reporter = new RateLimitReporter({ warn } as never);

		reporter.attach({ toUser });
		reporter.report(REF, HIT, "polyfill");

		expect(warn).toHaveBeenCalledOnce();
		expect(toUser).not.toHaveBeenCalled();
	});
});
