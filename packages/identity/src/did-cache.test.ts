import { type DidDocument, IdResolver } from "@atproto/identity";
import { describe, expect, it, vi } from "vitest";
import { BackgroundRefreshCache, shareInFlightLookups } from "./did-cache.js";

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

describe("shareInFlightLookups", () => {
	const plcResponse = () => {
		return new Response(JSON.stringify(documentFor("https://pds.test")), {
			headers: { "content-type": "application/json" },
		});
	};

	it("sends concurrent lookups of one DID to plc once", async () => {
		const fetch = vi.fn(async () => plcResponse());
		const resolver = new IdResolver({ plcUrl: "https://plc.test", fetch });

		shareInFlightLookups(resolver.did);

		const docs = await Promise.all([
			resolver.did.resolve(DID),
			resolver.did.resolve(DID),
			resolver.did.resolveAtprotoKey(DID).catch(() => null),
		]);

		expect(fetch).toHaveBeenCalledTimes(1);
		expect(docs[0]).toEqual(docs[1]);
	});

	it("looks a DID up again once the earlier lookup finished", async () => {
		const fetch = vi.fn(async () => plcResponse());
		const resolver = new IdResolver({ plcUrl: "https://plc.test", fetch });

		shareInFlightLookups(resolver.did);

		await resolver.did.resolve(DID, true);
		await resolver.did.resolve(DID, true);

		expect(fetch).toHaveBeenCalledTimes(2);
	});
});
