import { ExpiringMap } from "@colibri-social/community";
import type { CredentialStorage, StoredCredential } from "@colibri-social/space";

const IN_MEMORY = { ttlMs: 10 * 60 * 1000, maxEntries: 50_000 };
const RELOAD_BEFORE_EXPIRY_MS = 5 * 60 * 1000;

export type RevocableCredentialStorage = CredentialStorage & {
	forgetRejected(space: string, credential: string): Promise<void>;
};

export const rememberedCredentials = (
	storage: RevocableCredentialStorage,
	now: () => number = Date.now,
): CredentialStorage => {
	const inMemory = new ExpiringMap<StoredCredential>({ ...IN_MEMORY, now });

	return {
		load: async (space) => {
			const remembered = inMemory.get(space);

			if (remembered && remembered.expiresAt.getTime() - now() > RELOAD_BEFORE_EXPIRY_MS) {
				return remembered;
			}

			const stored = await storage.load(space);

			if (stored) inMemory.set(space, stored);

			return stored;
		},
		save: async (space, credential) => {
			await storage.save(space, credential);
			inMemory.set(space, credential);
		},
		forget: async (space) => {
			const rejected = inMemory.get(space);

			inMemory.delete(space);

			if (rejected) {
				await storage.forgetRejected(space, rejected.credential);
			} else {
				await storage.forget(space);
			}

			inMemory.delete(space);
		},
	};
};
