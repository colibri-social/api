import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type CachedIdentity,
	IdentityResolver,
	type IdentityResolverOptions,
	type IdentityStore,
} from "./resolver.js";

type LookupOptions = {
	handleOwner?: string;
	onStoreError?: NonNullable<IdentityResolverOptions["onStoreError"]>;
};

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

describe("IdentityResolver when a lookup fails", () => {
	const DAY_OLD = new Date(Date.now() - 86_400_000);

	const documentFor = (did: string, handle: string) => {
		return {
			id: did,
			alsoKnownAs: [`at://${handle}`],
			verificationMethod: [
				{
					id: `${did}#atproto`,
					type: "Multikey",
					controller: did,
					publicKeyMultibase: "zQ3shokFTS3brHcDQrn82RUDfCZESWL1ZdCEJwekUDPQiYBme",
				},
			],
			service: [
				{
					id: "#atproto_pds",
					type: "AtprotoPersonalDataServer",
					serviceEndpoint: "https://pds.test",
				},
			],
		};
	};

	const withLookups = (
		identityStore: IdentityStore,
		documentOf: () => Promise<unknown>,
		{ handleOwner = DID, onStoreError }: LookupOptions = {},
	) => {
		const identity = new IdentityResolver({
			plcUrl: "http://plc.invalid",
			staleSeconds: 3600,
			maxSeconds: 86_400,
			store: identityStore,
			handleTtlSeconds: 3600,
			negativeHandleTtlSeconds: 300,
			...(onStoreError ? { onStoreError } : {}),
		});

		const inner = identity as unknown as {
			resolver: {
				did: { resolve: () => Promise<unknown> };
				handle: { resolve: () => Promise<string> };
			};
		};

		const lookUp = vi.fn(documentOf);

		inner.resolver.did.resolve = lookUp;
		inner.resolver.handle.resolve = async () => handleOwner;

		return { identity, lookUp };
	};

	const unreachable = async () => {
		throw new Error("the directory is down");
	};

	const settled = () => {
		return new Promise((resolve) => setTimeout(resolve, 20));
	};

	afterEach(() => {
		vi.useRealTimers();
	});

	it("keeps a stored handle while the directory is down, and asks again later", async () => {
		const { store: impl, saved } = store([cached({ fetchedAt: DAY_OLD })]);
		const { identity, lookUp } = withLookups(impl, unreachable);

		await identity.resolveVerifiedHandles([DID]);
		await settled();

		const asked = lookUp.mock.calls.length;
		const again = await identity.resolveVerifiedHandles([DID]);

		await settled();

		expect(again.get(DID)).toBe("alice.test");
		expect(lookUp).toHaveBeenCalledTimes(asked);
		expect(saved).toEqual([]);

		vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 301_000 });
		await identity.resolveVerifiedHandles([DID]);
		await settled();

		expect(lookUp.mock.calls.length).toBeGreaterThan(asked);
	});

	it("doesn't ask for an unknown account again right after a failure", async () => {
		const { store: impl, saved } = store([]);
		const { identity, lookUp } = withLookups(impl, unreachable);

		expect((await identity.resolveVerifiedHandles([DID])).get(DID)).toBeNull();

		const asked = lookUp.mock.calls.length;

		expect((await identity.resolveVerifiedHandles([DID])).get(DID)).toBeNull();
		expect(lookUp).toHaveBeenCalledTimes(asked);
		expect(saved).toEqual([]);
	});

	it.each([
		["no longer exists", async () => null, DID],
		[
			"was deleted",
			async () => {
				throw Object.assign(new Error("Gone"), { status: 410 });
			},
			DID,
		],
		["claims a handle of another account", async () => documentFor(DID, "bob.test"), OTHER],
	])("drops the handle of an account that %s", async (_name, documentOf, handleOwner) => {
		const { store: impl, saved } = store([cached({ fetchedAt: DAY_OLD })]);
		const { identity } = withLookups(impl, documentOf, { handleOwner });

		await identity.resolveVerifiedHandles([DID]);
		await vi.waitFor(() => expect(saved).toHaveLength(1));

		expect(saved[0]?.[0]).toMatchObject({ did: DID, handleVerified: false });
		expect((await identity.resolveVerifiedHandles([DID])).get(DID)).toBeNull();
	});

	it("shows handles but saves nothing when the store can't be read", async () => {
		const { store: impl, saved } = store([]);
		const onStoreError = vi.fn();
		const failure = new Error("the database is busy");

		impl.load = async () => {
			throw failure;
		};

		const { identity } = withLookups(impl, async () => documentFor(DID, "alice.test"), {
			onStoreError,
		});

		const resolved = await identity.resolveVerifiedHandles([DID]);

		await settled();

		expect(resolved.get(DID)).toBe("alice.test");
		expect(saved).toEqual([]);
		expect(onStoreError).toHaveBeenCalledExactlyOnceWith("load", failure, 1);
	});

	it("saves a handle it looked up", async () => {
		const { store: impl, saved } = store([]);
		const { identity } = withLookups(impl, async () => documentFor(DID, "alice.test"));

		expect((await identity.resolveVerifiedHandles([DID])).get(DID)).toBe("alice.test");

		await vi.waitFor(() => expect(saved).toHaveLength(1));

		expect(saved[0]?.[0]).toMatchObject({ handle: "alice.test", handleVerified: true });
	});
});
