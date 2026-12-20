import { type DidDocument, IdResolver } from "@atproto/identity";
import { describe, expect, it } from "vitest";
import { BackgroundRefreshCache } from "./did-cache.js";

const DID = "did:plc:7fkdlwjqmzcuvvpjbztkaaaa";

const documentFor = (pds: string): DidDocument => {
	return {
		id: DID,
		alsoKnownAs: ["at://alice.test"],
		service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: pds }],
	};
};

const staleCache = async (doc: DidDocument) => {
	const cache = new BackgroundRefreshCache(0, 60_000);

	await cache.cacheDid(DID, doc);
	await new Promise((resolve) => setTimeout(resolve, 2));

	return cache;
};

describe("BackgroundRefreshCache", () => {
	it("serves a stale document without waiting for the refresh", async () => {
		const cache = await staleCache(documentFor("https://old.test"));

		const resolver = new IdResolver({
			plcUrl: "https://plc.test",
			didCache: cache,
			fetch: () => new Promise<Response>(() => {}),
		});

		const doc = await resolver.did.resolve(DID);

		expect(doc?.service?.[0]?.serviceEndpoint).toBe("https://old.test");
	});

	it("keeps the stale document when the refresh fails", async () => {
		const cache = await staleCache(documentFor("https://old.test"));

		await cache.refreshCache(DID, async () => {
			throw new Error("plc unreachable");
		});

		await new Promise((resolve) => setTimeout(resolve, 0));

		const cached = await cache.checkCache(DID);

		expect(cached?.doc.service?.[0]?.serviceEndpoint).toBe("https://old.test");
	});

	it("stores the refreshed document once it arrives", async () => {
		const cache = await staleCache(documentFor("https://old.test"));

		await cache.refreshCache(DID, async () => documentFor("https://new.test"));
		await new Promise((resolve) => setTimeout(resolve, 0));

		const cached = await cache.checkCache(DID);

		expect(cached?.doc.service?.[0]?.serviceEndpoint).toBe("https://new.test");
	});

	it("runs one refresh per DID and waits a minute after a failure", async () => {
		const cache = await staleCache(documentFor("https://old.test"));
		let calls = 0;

		const failing = async () => {
			calls += 1;

			throw new Error("plc unreachable");
		};

		await cache.refreshCache(DID, failing);
		await cache.refreshCache(DID, failing);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await cache.refreshCache(DID, failing);

		expect(calls).toBe(1);
	});
});
