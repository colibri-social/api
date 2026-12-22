import { describe, expect, it } from "vitest";
import { packetLossOf } from "./packet-loss.js";

const stream = (
	stats: { type: string; bitrate: number; fractionLost: number }[],
	paused = false,
) => {
	return { paused, getStats: async () => stats };
};

const inbound = (bitrate: number, fractionLost: number) => {
	return { type: "inbound-rtp", bitrate, fractionLost };
};

const outbound = (bitrate: number, fractionLost: number) => {
	return { type: "outbound-rtp", bitrate, fractionLost };
};

describe("packetLossOf", () => {
	it("reports the lost share as a ratio", async () => {
		expect(await packetLossOf([stream([inbound(32_000, 64)])], "inbound-rtp")).toBe(0.25);
	});

	it("weighs each stream by its bitrate", async () => {
		const streams = [stream([inbound(30_000, 0)]), stream([inbound(10_000, 128)])];

		expect(await packetLossOf(streams, "inbound-rtp")).toBe(0.125);
	});

	it("ignores the sender's stream in the stats of a viewer", async () => {
		const viewer = stream([outbound(32_000, 0), inbound(32_000, 128)]);

		expect(await packetLossOf([viewer], "outbound-rtp")).toBe(0);
	});

	it("skips paused, silent and failing streams", async () => {
		const failing = {
			paused: false,
			getStats: async () => {
				throw new Error("closed");
			},
		};

		const streams = [stream([inbound(32_000, 255)], true), stream([inbound(0, 255)]), failing];

		expect(await packetLossOf(streams, "inbound-rtp")).toBe(0);
	});
});
