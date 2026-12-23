import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import type { CredentialStorage, StoredCredential } from "@colibri-social/space";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rememberedCredentials } from "./remembered-credentials.js";
import { drizzleCredentialStorage } from "./stores.js";

const SPACE = "at://did:plc:community/social.colibri.channel/general" as Parameters<
	CredentialStorage["load"]
>[0];

const MINUTE = 60_000;

let now: number;
let loads: number;
let testDatabase: TestDatabase;
let database: CredentialStorage;
let credentials: CredentialStorage;

const credentialUntil = (name: string, expiresAt: number): StoredCredential => {
	return {
		credential: name,
		privateKey: `${name}-key`,
		keyDid: `did:key:${name}`,
		expiresAt: new Date(expiresAt),
	};
};

beforeAll(async () => {
	testDatabase = await openTestDatabase();
});

afterAll(async () => {
	await testDatabase.destroy();
});

beforeEach(async () => {
	now = 0;
	loads = 0;

	const stored = drizzleCredentialStorage(testDatabase);

	await stored.forget(SPACE);

	const counted = {
		...stored,
		load: async (space: Parameters<CredentialStorage["load"]>[0]) => {
			loads += 1;

			return stored.load(space);
		},
	};

	database = counted;
	credentials = rememberedCredentials(counted, () => now);
});

describe("rememberedCredentials", () => {
	it("reads a stored credential from the database once", async () => {
		const stored = credentialUntil("first", 60 * MINUTE);

		await database.save(SPACE, stored);

		expect(await credentials.load(SPACE)).toEqual(stored);
		expect(await credentials.load(SPACE)).toEqual(stored);
		expect(loads).toBe(1);
	});

	it("writes a new credential to the database and remembers it", async () => {
		const saved = credentialUntil("first", 60 * MINUTE);

		await credentials.save(SPACE, saved);

		expect(await credentials.load(SPACE)).toEqual(saved);
		expect(loads).toBe(0);
		expect(await database.load(SPACE)).toEqual(saved);
	});

	it("asks again after ten minutes", async () => {
		await credentials.save(SPACE, credentialUntil("first", 60 * MINUTE));
		await database.save(SPACE, credentialUntil("second", 60 * MINUTE));

		now = 9 * MINUTE;
		expect((await credentials.load(SPACE))?.credential).toBe("first");

		now = 10 * MINUTE;
		expect((await credentials.load(SPACE))?.credential).toBe("second");
	});

	it("looks for a renewal from another node shortly before the expiry", async () => {
		await credentials.save(SPACE, credentialUntil("first", 6 * MINUTE));
		await database.save(SPACE, credentialUntil("second", 60 * MINUTE));

		expect((await credentials.load(SPACE))?.credential).toBe("first");

		now = 2 * MINUTE;
		expect((await credentials.load(SPACE))?.credential).toBe("second");
	});

	it("forgets a credential in memory and in the database", async () => {
		await credentials.save(SPACE, credentialUntil("first", 60 * MINUTE));
		await credentials.forget(SPACE);

		expect(await credentials.load(SPACE)).toBeNull();
		expect(await database.load(SPACE)).toBeNull();
	});

	it("keeps a newer credential from another node when the remembered one is rejected", async () => {
		await credentials.save(SPACE, credentialUntil("rejected", 60 * MINUTE));
		await database.save(SPACE, credentialUntil("newer", 60 * MINUTE));
		await credentials.forget(SPACE);

		expect((await credentials.load(SPACE))?.credential).toBe("newer");
	});

	it("deletes the stored credential when it remembers none", async () => {
		await database.save(SPACE, credentialUntil("stored", 60 * MINUTE));
		await credentials.forget(SPACE);

		expect(await database.load(SPACE)).toBeNull();
	});

	it("keeps asking for a space without a credential", async () => {
		expect(await credentials.load(SPACE)).toBeNull();

		await database.save(SPACE, credentialUntil("first", 60 * MINUTE));

		expect((await credentials.load(SPACE))?.credential).toBe("first");
	});
});
