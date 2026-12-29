import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { P256Keypair } from "@atproto/crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IdentityResolutionError, MissingKemKeyError, MissingPdsError } from "./errors.js";
import { type CachedIdentity, IdentityResolver, type IdentityStore } from "./resolver.js";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";

const store = (rows: CachedIdentity[]) => {
	const saved: CachedIdentity[][] = [];
	const byDid = new Map(rows.map((row) => [row.did, row]));

	const impl: IdentityStore = {
		load: async (dids) => new Map([...byDid].filter(([did]) => dids.includes(did))),
		save: async (entries) => {
			saved.push([...entries]);

			for (const entry of entries) byDid.set(entry.did, entry);
		},
	};

	return { store: impl, saved };
};

const cached = (overrides: Partial<CachedIdentity> = {}): CachedIdentity => {
	return {
		did: DID,
		handle: "alice.test",
		handleVerified: true,
		pds: "https://pds.test",
		signingKey: null,
		fetchedAt: new Date(),
		...overrides,
	};
};

const notFound: typeof fetch = async () => {
	return new Response(null, { status: 404 });
};

const resolver = (identityStore: IdentityStore, fetch = globalThis.fetch) => {
	return new IdentityResolver({
		plcUrl: "http://plc.invalid",
		fetch,
		staleSeconds: 3600,
		maxSeconds: 86_400,
		store: identityStore,
		handleTtlSeconds: 3600,
		negativeHandleTtlSeconds: 300,
	});
};

describe("resolveVerifiedHandles", () => {
	it("serves a fresh verified handle from the store without resolving", async () => {
		const { store: impl, saved } = store([cached()]);

		const resolved = await resolver(impl).resolveVerifiedHandles([DID]);

		expect(resolved.get(DID)).toBe("alice.test");
		expect(saved).toEqual([]);
	});

	it("reports null for a cached handle that failed verification", async () => {
		const { store: impl, saved } = store([cached({ handleVerified: false })]);

		const resolved = await resolver(impl).resolveVerifiedHandles([DID]);

		expect(resolved.get(DID)).toBeNull();
		expect(saved).toEqual([]);
	});

	it("re-resolves a failed verification in the background once it falls outside the negative TTL", async () => {
		const stale = new Date(Date.now() - 600 * 1000);
		const { store: impl, saved } = store([cached({ handleVerified: false, fetchedAt: stale })]);

		const resolved = await resolver(impl, notFound).resolveVerifiedHandles([DID]);

		expect(resolved.get(DID)).toBeNull();
		await vi.waitFor(() => expect(saved).toHaveLength(1));
	});

	it("keeps a verified handle past the negative TTL", async () => {
		const older = new Date(Date.now() - 600 * 1000);
		const { store: impl, saved } = store([cached({ fetchedAt: older })]);

		const resolved = await resolver(impl).resolveVerifiedHandles([DID]);

		expect(resolved.get(DID)).toBe("alice.test");
		expect(saved).toEqual([]);
	});

	it("serves a stale handle at once and writes the re-resolved entry back", async () => {
		const stale = new Date(Date.now() - 7200 * 1000);
		const { store: impl, saved } = store([cached({ fetchedAt: stale })]);
		const identities = resolver(impl, notFound);

		const first = await identities.resolveVerifiedHandles([DID]);
		const second = await identities.resolveVerifiedHandles([DID]);

		expect(first.get(DID)).toBe("alice.test");
		expect(second.get(DID)).toBe("alice.test");
		await vi.waitFor(() => expect(saved).toHaveLength(1));
		expect(saved[0]?.[0]).toMatchObject({ did: DID, handleVerified: false });
		expect((await identities.resolveVerifiedHandles([DID])).get(DID)).toBeNull();
	});

	it("treats an entry that was never verified as a miss", async () => {
		const { store: impl, saved } = store([cached({ handleVerified: null })]);

		await resolver(impl, notFound).resolveVerifiedHandles([DID]);

		await vi.waitFor(() => expect(saved).toHaveLength(1));
	});

	it("answers a miss without waiting for the store to save it", async () => {
		const { store: impl } = store([]);

		impl.save = () => new Promise(() => {});

		const resolved = await resolver(impl).resolveVerifiedHandles([DID]);

		expect(resolved.get(DID)).toBeNull();
	});

	it("collapses duplicate DIDs and keeps unrelated ones separate", async () => {
		const { store: impl } = store([cached(), cached({ did: OTHER, handle: "bob.test" })]);

		const resolved = await resolver(impl).resolveVerifiedHandles([DID, DID, OTHER]);

		expect(resolved.size).toBe(2);
		expect(resolved.get(DID)).toBe("alice.test");
		expect(resolved.get(OTHER)).toBe("bob.test");
	});

	it("returns an empty map for no DIDs", async () => {
		const { store: impl } = store([]);

		expect((await resolver(impl).resolveVerifiedHandles([])).size).toBe(0);
	});

	it("resolveVerifiedHandle reads through the same cache", async () => {
		const { store: impl, saved } = store([cached()]);

		expect(await resolver(impl).resolveVerifiedHandle(DID)).toBe("alice.test");
		expect(saved).toEqual([]);
	});
});

describe("signingKeyFor", () => {
	const KEY = "did:key:zQ3shWWLnM6rug8V4CbHxLbDN6gA14JCekjyKZQi2kmF7WAev";
	let server: Server | null = null;

	afterEach(async () => {
		await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
		server = null;
	});

	const serveDocument = async (document: (did: string) => unknown): Promise<string> => {
		server = createServer((_, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify(document(did)));
		});

		await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", () => resolve()));

		const did = `did:web:localhost%3A${(server.address() as AddressInfo).port}`;

		return did;
	};

	it("accepts a DID document that carries only a signing key", async () => {
		const did = await serveDocument((id) => ({
			id,
			verificationMethod: [
				{
					id: `${id}#atproto`,
					type: "Multikey",
					controller: id,
					publicKeyMultibase: KEY.replace("did:key:", ""),
				},
			],
		}));

		await expect(resolver(store([]).store).signingKeyFor(did, false)).resolves.toBe(KEY);
	});

	it("reports a document without a PDS as MissingPdsError", async () => {
		const did = await serveDocument((id) => ({
			id,
			verificationMethod: [
				{
					id: `${id}#atproto`,
					type: "Multikey",
					controller: id,
					publicKeyMultibase: KEY.replace("did:key:", ""),
				},
			],
		}));

		await expect(resolver(store([]).store).resolveDid(did)).rejects.toBeInstanceOf(MissingPdsError);
	});

	it("resolves a document without a handle", async () => {
		const did = await serveDocument((id) => ({
			id,
			alsoKnownAs: ["at://"],
			verificationMethod: [
				{
					id: `${id}#atproto`,
					type: "Multikey",
					controller: id,
					publicKeyMultibase: "zQ3shhDZeUurHvL6sQJe9Nr4AdVTJ85SXVLSb3fACygaN7VFm",
				},
			],
			service: [
				{
					id: "#atproto_pds",
					type: "AtprotoPersonalDataServer",
					serviceEndpoint: "https://pds.test",
				},
			],
		}));

		const identity = await resolver(store([]).store).resolveAtIdentifier(did);

		expect(identity).toMatchObject({ did, handle: null, pds: "https://pds.test" });
	});

	it("resolves a service identity whose document has no PDS", async () => {
		const did = await serveDocument((id) => ({
			id,
			verificationMethod: [
				{
					id: `${id}#atproto`,
					type: "Multikey",
					controller: id,
					publicKeyMultibase: KEY.replace("did:key:", ""),
				},
			],
		}));

		const identity = await resolver(store([]).store).resolveServiceIdentity(did);

		expect(identity).toEqual({ did, handle: null, signingKey: KEY });
	});

	it("refuses a service identity without a signing key", async () => {
		const did = await serveDocument((id) => ({ id, verificationMethod: [] }));

		await expect(resolver(store([]).store).resolveServiceIdentity(did)).rejects.toBeInstanceOf(
			IdentityResolutionError,
		);
	});

	it("keeps a document that fails for other reasons a plain resolution error", async () => {
		const did = await serveDocument((id) => ({
			id,
			alsoKnownAs: ["at://alice.test"],
			verificationMethod: [],
			service: [
				{
					id: "#atproto_pds",
					type: "AtprotoPersonalDataServer",
					serviceEndpoint: "https://pds.test",
				},
			],
		}));

		const failure = await resolver(store([]).store)
			.resolveDid(did)
			.catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(IdentityResolutionError);
		expect(failure).not.toBeInstanceOf(MissingPdsError);
	});

	it("refuses a did:key issuer", async () => {
		await expect(resolver(store([]).store).signingKeyFor(KEY, false)).rejects.toThrow(
			"not a did:plc or did:web identity",
		);
	});

	it("resolves the #atproto_kem key apart from the signing key", async () => {
		const kem = (await P256Keypair.create()).did();

		const did = await serveDocument((id) => ({
			id,
			verificationMethod: [
				{
					id: `${id}#atproto`,
					type: "Multikey",
					controller: id,
					publicKeyMultibase: KEY.replace("did:key:", ""),
				},
				{
					id: `${id}#atproto_kem`,
					type: "Multikey",
					controller: id,
					publicKeyMultibase: kem.replace("did:key:", ""),
				},
			],
		}));

		await expect(resolver(store([]).store).kemKeyFor(did)).resolves.toBe(kem);
	});

	it("finds a service endpoint by its fragment, in either id form", async () => {
		const did = await serveDocument((id) => ({
			id,
			service: [
				{ id: "#colibri_appview", type: "ColibriAppView", serviceEndpoint: "https://a.example" },
				{ id: `${id}#colibri_notifs`, type: "Notifs", serviceEndpoint: "https://b.example" },
			],
		}));

		const resolve = resolver(store([]).store);

		await expect(resolve.serviceEndpointFor(did, "colibri_appview")).resolves.toBe(
			"https://a.example",
		);

		await expect(resolve.serviceEndpointFor(did, "colibri_notifs")).resolves.toBe(
			"https://b.example",
		);

		await expect(resolve.serviceEndpointFor(did, "atproto_pds")).resolves.toBeUndefined();
	});

	it("fetches the document again when the cached one has no KEM key yet", async () => {
		const kem = (await P256Keypair.create()).did();
		let served = 0;

		const did = await serveDocument((id) => {
			served += 1;

			const signing = {
				id: `${id}#atproto`,
				type: "Multikey",
				controller: id,
				publicKeyMultibase: KEY.replace("did:key:", ""),
			};

			const kemKey = {
				id: `${id}#atproto_kem`,
				type: "Multikey",
				controller: id,
				publicKeyMultibase: kem.replace("did:key:", ""),
			};

			return {
				id,
				verificationMethod: served === 1 ? [signing] : [signing, kemKey],
			};
		});

		const resolve = resolver(store([]).store);

		await resolve.signingKeyFor(did, false);

		await expect(resolve.kemKeyFor(did)).resolves.toBe(kem);
		expect(served).toBe(2);
	});

	it("returns the new keys once a changed document is fetched", async () => {
		const [oldKey, newKey, oldKem, newKem] = await Promise.all(
			Array.from({ length: 4 }, async () => (await P256Keypair.create()).did()),
		);

		let current = { atproto: oldKey, atproto_kem: oldKem };

		const did = await serveDocument((id) => ({
			id,
			verificationMethod: Object.entries(current).map(([fragment, key]) => ({
				id: `${id}#${fragment}`,
				type: "Multikey",
				controller: id,
				publicKeyMultibase: key?.replace("did:key:", ""),
			})),
		}));

		const resolve = resolver(store([]).store);

		await expect(resolve.signingKeyFor(did, false)).resolves.toBe(oldKey);
		await expect(resolve.kemKeyFor(did)).resolves.toBe(oldKem);

		current = { atproto: newKey, atproto_kem: newKem };

		await expect(resolve.signingKeyFor(did, false)).resolves.toBe(oldKey);
		await expect(resolve.signingKeyFor(did, true)).resolves.toBe(newKey);
		await expect(resolve.signingKeyFor(did, false)).resolves.toBe(newKey);
		await expect(resolve.kemKeyFor(did)).resolves.toBe(newKem);
	});

	it("reports an account without a published KEM key", async () => {
		const did = await serveDocument((id) => ({
			id,
			verificationMethod: [
				{
					id: `${id}#atproto`,
					type: "Multikey",
					controller: id,
					publicKeyMultibase: KEY.replace("did:key:", ""),
				},
			],
		}));

		await expect(resolver(store([]).store).kemKeyFor(did)).rejects.toBeInstanceOf(
			MissingKemKeyError,
		);
	});
});

describe("IdentityResolver.resolveHandle", () => {
	const withHandleLookup = (lookUp: (handle: string) => Promise<string | undefined>) => {
		const identity = resolver(store([]).store);
		const inner = identity as unknown as { resolver: { handle: { resolve: typeof lookUp } } };
		const spy = vi.fn(lookUp);

		inner.resolver.handle.resolve = spy;

		return { identity, spy };
	};

	it("answers a repeated handle from memory", async () => {
		const { identity, spy } = withHandleLookup(async () => DID);

		await expect(identity.resolveHandle("alice.test")).resolves.toBe(DID);
		await expect(identity.resolveHandle("alice.test")).resolves.toBe(DID);

		expect(spy).toHaveBeenCalledTimes(1);
	});

	it("shares one lookup between concurrent calls", async () => {
		const { identity, spy } = withHandleLookup(async () => DID);

		await Promise.all([identity.resolveHandle("alice.test"), identity.resolveHandle("alice.test")]);

		expect(spy).toHaveBeenCalledTimes(1);
	});

	it("tries a handle that failed to resolve again", async () => {
		const { identity, spy } = withHandleLookup(async () => undefined);

		await expect(identity.resolveHandle("ghost.test")).rejects.toThrow();
		await expect(identity.resolveHandle("ghost.test")).rejects.toThrow();

		expect(spy).toHaveBeenCalledTimes(2);
	});
});

describe("an account that moves to another PDS", () => {
	const movingAccount = () => {
		const account = { pds: "https://old.test", lookups: 0 };

		const fetch: typeof globalThis.fetch = async () => {
			account.lookups += 1;

			return Response.json({
				id: DID,
				alsoKnownAs: ["at://alice.test"],
				verificationMethod: [
					{
						id: `${DID}#atproto`,
						type: "Multikey",
						controller: DID,
						publicKeyMultibase: "zQ3shXjHeiBuRCKmM36cuYnm7YEMzhGnCmCyW92sRJ9pribSF",
					},
				],
				service: [
					{
						id: "#atproto_pds",
						type: "AtprotoPersonalDataServer",
						serviceEndpoint: account.pds,
					},
				],
			});
		};

		return { account, identities: resolver(store([]).store, fetch) };
	};

	afterEach(() => {
		vi.useRealTimers();
	});

	it("serves the old PDS until the account is forgotten", async () => {
		const { account, identities } = movingAccount();

		await identities.resolveDid(DID);
		account.pds = "https://new.test";

		expect((await identities.resolveDid(DID)).pds).toBe("https://old.test");

		await identities.forget(DID);

		expect(account.lookups).toBe(1);
		expect((await identities.resolveDid(DID)).pds).toBe("https://new.test");
	});

	it("rechecks an account at most once a minute", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });

		const { account, identities } = movingAccount();

		await identities.resolveDid(DID);
		account.pds = "https://new.test";

		expect((await identities.recheckDid(DID)).pds).toBe("https://new.test");

		await identities.recheckDid(DID);

		expect(account.lookups).toBe(2);

		vi.setSystemTime(Date.now() + 61_000);
		await identities.recheckDid(DID);

		expect(account.lookups).toBe(3);
	});
});
