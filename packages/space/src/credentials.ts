import { parseSpaceToken } from "@atproto/space";
import { SpaceCredentialError, XrpcError } from "./errors.js";
import type { SpaceHostResolver } from "./host.js";
import { type HostHeaders, withHostHeaders } from "./host-headers.js";
import { XrpcClient } from "./http.js";
import { SpaceKey } from "./space-key.js";
import { parseSpaceRef, type SpaceRefString } from "./space-ref.js";

export type SpaceCredential = {
	credential: string;
	key: SpaceKey;
	expiresAt: Date;
	spaceRev: string | null;
};

export type StoredCredential = {
	credential: string;
	privateKey: string;
	keyDid: string;
	expiresAt: Date;
};

export type CredentialStorage = {
	load(space: SpaceRefString): Promise<StoredCredential | null>;
	save(space: SpaceRefString, credential: StoredCredential): Promise<void>;
	forget(space: SpaceRefString): Promise<void>;
};

export const inMemoryCredentialStorage = (): CredentialStorage => {
	const held = new Map<string, StoredCredential>();

	return {
		load: async (space) => held.get(space) ?? null,
		save: async (space, credential) => void held.set(space, credential),
		forget: async (space) => void held.delete(space),
	};
};

export type DelegationTokenProvider = (space: SpaceRefString) => Promise<string | null>;

export type NotifyTarget = {
	endpoint: string;
	token: string;
};

export type NotifyTargetProvider = (space: SpaceRefString) => Promise<NotifyTarget | null>;

export type SpaceCredentialsOptions = {
	hosts: SpaceHostResolver;
	delegation: DelegationTokenProvider;
	storage?: CredentialStorage;
	clientAttestation?: (space: SpaceRefString) => Promise<string | undefined>;
	notify?: NotifyTargetProvider;
	renewBeforeSeconds?: number;
	hostHeaders?: HostHeaders;
	fetch?: typeof globalThis.fetch;
};

const AUTHORIZE_SPACE_SYNC = "com.atproto.space.authorizeSpaceSync";

export class SpaceCredentials {
	private readonly storage: CredentialStorage;
	private readonly renewBeforeMs: number;
	private readonly inFlight = new Map<string, Promise<SpaceCredential>>();
	private readonly keys = new WeakMap<StoredCredential, SpaceKey>();

	constructor(private readonly options: SpaceCredentialsOptions) {
		this.storage = options.storage ?? inMemoryCredentialStorage();
		this.renewBeforeMs = (options.renewBeforeSeconds ?? 300) * 1000;
	}

	async acquire(space: SpaceRefString): Promise<SpaceCredential> {
		const existing = this.inFlight.get(space);

		if (existing) return existing;

		const pending = this.resolve(space).finally(() => this.inFlight.delete(space));

		this.inFlight.set(space, pending);

		return pending;
	}

	async acquireWith(space: SpaceRefString, delegationToken: string): Promise<SpaceCredential> {
		return this.mint(space, delegationToken);
	}

	async reauthorize(space: SpaceRefString): Promise<SpaceCredential> {
		return this.mint(space);
	}

	async expiry(space: SpaceRefString): Promise<Date | null> {
		const stored = await this.storage.load(space);

		return stored && stored.expiresAt.getTime() > Date.now() ? stored.expiresAt : null;
	}

	async invalidate(space: SpaceRefString): Promise<void> {
		await this.storage.forget(space);
	}

	private async resolve(space: SpaceRefString): Promise<SpaceCredential> {
		const stored = await this.storage.load(space);

		if (!stored) return this.mint(space);

		if (stored.expiresAt.getTime() - Date.now() > this.renewBeforeMs) {
			return this.held(stored);
		}

		try {
			return await this.mint(space);
		} catch (error) {
			if (!this.outlives(stored, error)) throw error;

			return this.held(stored);
		}
	}

	private async held(stored: StoredCredential): Promise<SpaceCredential> {
		return {
			credential: stored.credential,
			key: await this.keyOf(stored),
			expiresAt: stored.expiresAt,
			spaceRev: null,
		};
	}

	private async keyOf(stored: StoredCredential): Promise<SpaceKey> {
		const known = this.keys.get(stored);

		if (known) return known;

		const key = await SpaceKey.fromExported(stored.privateKey);

		this.keys.set(stored, key);

		return key;
	}

	private outlives(stored: StoredCredential, error: unknown): boolean {
		if (!(error instanceof SpaceCredentialError)) return false;
		if (error.reason !== "noDelegationToken") return false;

		return stored.expiresAt.getTime() > Date.now();
	}

	private async mint(space: SpaceRefString, delegationToken?: string): Promise<SpaceCredential> {
		try {
			return await this.exchange(space, delegationToken);
		} catch (error) {
			const replayable =
				delegationToken === undefined &&
				error instanceof SpaceCredentialError &&
				error.reason === "invalidDelegationToken";

			if (!replayable) throw error;

			return this.exchange(space);
		}
	}

	private async exchange(
		space: SpaceRefString,
		delegationToken?: string,
	): Promise<SpaceCredential> {
		const token = delegationToken ?? (await this.options.delegation(space));

		if (!token) {
			throw new SpaceCredentialError(
				space,
				"noDelegationToken",
				`no session can mint a delegation token for ${space}`,
			);
		}

		const { authority } = parseSpaceRef(space);
		const host = await this.options.hosts.hostFor(authority);
		const key = await SpaceKey.generate();
		const clientAttestation = await this.options.clientAttestation?.(space);
		const notify = await this.options.notify?.(space);

		const authorizeAt = (service: string) => {
			const client = new XrpcClient({ service, fetch: this.options.fetch });

			const input = {
				space,
				credentialKey: key.did,
				delegationToken: token,
				...(clientAttestation ? { clientAttestation } : {}),
				...(notify ? { notify } : {}),
			};

			return withHostHeaders(
				this.options.hostHeaders,
				authority,
				service,
				{ kind: "none" },
				(auth) =>
					client.procedure<{ credential: string; spaceRev?: string }>(
						AUTHORIZE_SPACE_SYNC,
						input,
						auth,
					),
			).catch((cause: unknown) => {
				throw toCredentialError(space, cause);
			});
		};

		const response = await authorizeAt(host).catch(async (error: unknown) => {
			const moved = await this.movedHost(authority, host);

			if (!moved) throw error;

			return authorizeAt(moved);
		});

		const expiresAt = expiryOf(space, response.credential);

		const stored = {
			credential: response.credential,
			privateKey: await key.export(),
			keyDid: key.did,
			expiresAt,
		};

		this.keys.set(stored, key);

		await this.storage.save(space, stored);

		return {
			credential: response.credential,
			key,
			expiresAt,
			spaceRev: response.spaceRev ?? null,
		};
	}

	private async movedHost(authority: string, tried: string): Promise<string | null> {
		if (!this.options.hosts.refresh) return null;

		const current = await this.options.hosts.refresh(authority).catch(() => null);

		return current && current !== tried ? current : null;
	}
}

const expiryOf = (space: SpaceRefString, credential: string): Date => {
	try {
		return new Date(parseSpaceToken("credential", credential).payload.exp * 1000);
	} catch (cause) {
		throw new SpaceCredentialError(
			space,
			"upstream",
			"space host returned an unreadable credential",
			{
				cause,
			},
		);
	}
};

const toCredentialError = (space: SpaceRefString, cause: unknown): SpaceCredentialError => {
	if (cause instanceof XrpcError) {
		if (cause.isSpaceDeleted) {
			return new SpaceCredentialError(space, "spaceDeleted", `${space} has been deleted`, {
				cause,
			});
		}

		if (cause.code === "CredentialRevoked") {
			return new SpaceCredentialError(
				space,
				"credentialRevoked",
				`the space credential for ${space} was revoked`,
				{ cause },
			);
		}

		if (cause.code === "BadSpaceSignature" || cause.code === "BadSpaceAudience") {
			return new SpaceCredentialError(
				space,
				"badSignature",
				`the space host rejected the request signature for ${space}`,
				{ cause },
			);
		}

		if (cause.code === "InvalidDelegationToken") {
			return new SpaceCredentialError(
				space,
				"invalidDelegationToken",
				`the authority rejected the delegation token for ${space}`,
				{ cause },
			);
		}

		if (
			cause.code === "SpaceNotFound" ||
			cause.code === "AccountNotAuthorized" ||
			cause.code === "AppNotAuthorized" ||
			cause.code === "NotAuthorized"
		) {
			return new SpaceCredentialError(
				space,
				"refused",
				`the authority refused access to ${space}`,
				{
					cause,
				},
			);
		}
	}

	return new SpaceCredentialError(space, "upstream", `could not obtain a credential for ${space}`, {
		cause,
	});
};
