import type { CredentialStorage, StoredCredential } from "@colibri-social/space";
import { inMemoryCredentialStorage } from "@colibri-social/space";
import { beforeEach, describe, expect, it } from "vitest";
import { rememberedCredentials } from "./remembered-credentials.js";

const SPACE = "at://did:plc:community/social.colibri.channel/general" as Parameters<
	CredentialStorage["load"]
>[0];

const MINUTE = 60_000;

let now: number;
let loads: number;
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

beforeEach(() => {
	now = 0;
	loads = 0;

	const stored = inMemoryCredentialStorage();

	database = {
		...stored,
		load: async (space) => {
			loads += 1;

			return stored.load(space);
		},
	};

	credentials = rememberedCredentials(database, () => now);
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

	it("keeps asking for a space without a credential", async () => {
		expect(await credentials.load(SPACE)).toBeNull();

		await database.save(SPACE, credentialUntil("first", 60 * MINUTE));

		expect((await credentials.load(SPACE))?.credential).toBe("first");
	});
});
