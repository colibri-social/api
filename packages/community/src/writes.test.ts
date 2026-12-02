import { XrpcError } from "@colibri-social/space";
import { describe, expect, it, vi } from "vitest";
import type { CommunityCredentials } from "./credentials.js";
import { CommunityWriter } from "./writes.js";

const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
const OTHER = "did:plc:otherxxxxxxxxxxxxxxxxxxxxxxx";

const limitedPds = (retryAfterSeconds: number | null) => {
	return {
		uploadBlob: vi.fn(async () => {
			throw new XrpcError(
				429,
				"RateLimitExceeded",
				"Rate Limit Exceeded",
				"uploadBlob",
				retryAfterSeconds,
			);
		}),
	};
};

const writerFor = (pds: object, clock: { now: number }) => {
	const credentials = {
		connect: async () => ({ pds, session: {} }),
	} as unknown as CommunityCredentials;

	return new CommunityWriter({ credentials, now: () => clock.now });
};

describe("CommunityWriter rate limits", () => {
	it("stops calling a host that rate limited the community until the hint passes", async () => {
		const clock = { now: 1_000_000 };
		const pds = limitedPds(30);
		const writer = writerFor(pds, clock);

		const upload = () => {
			return writer.uploadBlob(COMMUNITY, new Uint8Array([1]), "image/png");
		};

		await expect(upload()).rejects.toMatchObject({ status: 429, retryAfterSeconds: 30 });

		clock.now += 10_000;

		await expect(upload()).rejects.toMatchObject({ status: 429, retryAfterSeconds: 20 });
		expect(pds.uploadBlob).toHaveBeenCalledOnce();

		clock.now += 20_000;

		await expect(upload()).rejects.toMatchObject({ status: 429 });
		expect(pds.uploadBlob).toHaveBeenCalledTimes(2);
	});

	it("pauses only the community the host limited", async () => {
		const clock = { now: 1_000_000 };
		const pds = limitedPds(null);
		const writer = writerFor(pds, clock);

		await expect(writer.uploadBlob(COMMUNITY, new Uint8Array([1]), "image/png")).rejects.toThrow();
		await expect(writer.uploadBlob(OTHER, new Uint8Array([1]), "image/png")).rejects.toThrow();

		expect(pds.uploadBlob).toHaveBeenCalledTimes(2);
	});
});
