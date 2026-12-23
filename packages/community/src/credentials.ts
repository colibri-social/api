import type { CredentialSource, Queryable, Schema } from "@colibri-social/appview-db";
import type { HostHeaders, HostSession, PdsAdmin } from "@colibri-social/space";
import { PdsClient, sessionWithHostHeaders, XrpcError } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { CommunityCredentialError, HostAuthorizationLost } from "./credential-errors.js";
import { generatePassword, type SecretBox } from "./crypto.js";
import { ExpiringMap } from "./expiring-map.js";
import {
	type ExpiredHandOvers,
	type HandOverResult,
	type HandOverState,
	HandOvers,
} from "./hand-over.js";

export type CommunityHost = {
	pds: PdsClient;
	session: HostSession;
};

export type OAuthHosts = {
	open(community: string): Promise<CommunityHost>;
	revoke?(community: string): Promise<void>;
};

export type PasswordLock = <T>(community: string, work: () => Promise<T>) => Promise<T>;

export type CredentialStoreDeps = {
	db: Queryable;
	tables: Schema;
	secrets: SecretBox;
	pds: PdsClient;
	admin: PdsAdmin | null;
	oauth?: OAuthHosts;
	currentHost?: (community: string) => Promise<string>;
	clientFor?: (endpoint: string) => PdsClient;
	hostHeaders?: HostHeaders;
	passwordLock?: PasswordLock;
	onChanged?: (community: string) => void;
	now?: () => Date;
	log?: (event: string, detail: Record<string, unknown>) => void;
};

export type StoredCredentials = {
	community: string;
	pdsEndpoint: string;
	identifier: string;
	password: string;
	source: "provisioned" | "registered";
};

export type OAuthCredentials = {
	community: string;
	pdsEndpoint: string;
	identifier: string;
	connectedBy: string;
};

export type CredentialRecord = {
	community: string;
	pdsEndpoint: string;
	identifier: string;
	source: CredentialSource;
	connectedBy: string | null;
	needsReauthAt: string | null;
	handOver: HandOverState | null;
	createdAt: string;
};

const CONFIRMED_IN_MEMORY = { ttlMs: 60_000, maxEntries: 50_000 };
const RECOVERY_COOLDOWN_MS = 30_000;
const UNRECOVERABLE_BACKOFF_MS = 10 * 60 * 1000;

const unsharedLock: PasswordLock = (_community, work) => {
	return work();
};

export const isCredentialRejection = (error: unknown): boolean => {
	return (
		error instanceof XrpcError &&
		[
			"AuthenticationRequired",
			"InvalidPassword",
			"AuthFactorTokenRequired",
			"AccountNotFound",
		].includes(error.code)
	);
};

export class CommunityCredentials {
	private readonly hosts = new Map<string, Promise<CommunityHost>>();
	private readonly clients = new Map<string, PdsClient>();
	private readonly nextAttemptAt = new Map<string, number>();
	private readonly confirmed: ExpiringMap<true>;
	private readonly now: () => Date;
	private readonly handOvers: HandOvers;
	private readonly passwordLock: PasswordLock;

	constructor(private readonly deps: CredentialStoreDeps) {
		this.now = deps.now ?? (() => new Date());
		this.passwordLock = deps.passwordLock ?? unsharedLock;

		this.confirmed = new ExpiringMap({
			...CONFIRMED_IN_MEMORY,
			now: () => this.now().getTime(),
		});

		this.handOvers = new HandOvers({
			db: deps.db,
			tables: deps.tables,
			pdsService: deps.pds.service,
			admin: deps.admin,
			currentHost: deps.currentHost,
			now: this.now,
			passwordLock: this.passwordLock,
			log: deps.log,
			describe: (community) => this.describe(community),
			load: (community) => this.load(community),
			store: (credentials, extras) => this.store(credentials, extras),
			evict: (community) => this.evict(community),
		});
	}

	clientFor(endpoint: string): PdsClient {
		if (endpoint === this.deps.pds.service) return this.deps.pds;

		const existing = this.clients.get(endpoint);

		if (existing) return existing;

		const client = this.deps.clientFor?.(endpoint) ?? new PdsClient({ service: endpoint });

		this.clients.set(endpoint, client);

		return client;
	}

	async store(
		credentials: StoredCredentials,
		extras: { handOver?: HandOverState } = {},
	): Promise<void> {
		const sealed = await this.deps.secrets.seal(credentials.password);

		const row = {
			community: credentials.community,
			pdsEndpoint: credentials.pdsEndpoint,
			identifier: credentials.identifier,
			passwordCiphertextBase64: sealed.ciphertextBase64,
			passwordNonceBase64: sealed.nonceBase64,
			source: credentials.source,
			connectedBy: null,
			needsReauthAt: null,
			handedOverBy: extras.handOver?.handedOverBy ?? null,
			handOverExpiresAt: extras.handOver?.expiresAt ?? null,
			createdAt: this.now().toISOString(),
		};

		await this.deps.db
			.insert(this.deps.tables.communityCredentials)
			.values(row)
			.onConflictDoUpdate({ target: this.deps.tables.communityCredentials.community, set: row });

		this.changed(credentials.community);
	}

	async storeOAuth(credentials: OAuthCredentials): Promise<void> {
		const row = {
			community: credentials.community,
			pdsEndpoint: credentials.pdsEndpoint,
			identifier: credentials.identifier,
			passwordCiphertextBase64: null,
			passwordNonceBase64: null,
			source: "oauth" as const,
			connectedBy: credentials.connectedBy,
			needsReauthAt: null,
			handedOverBy: null,
			handOverExpiresAt: null,
			createdAt: this.now().toISOString(),
		};

		await this.deps.db
			.insert(this.deps.tables.communityCredentials)
			.values(row)
			.onConflictDoUpdate({ target: this.deps.tables.communityCredentials.community, set: row });

		this.changed(credentials.community);
	}

	async describe(community: string): Promise<CredentialRecord | null> {
		const table = this.deps.tables.communityCredentials;

		const [row] = await this.deps.db
			.select()
			.from(table)
			.where(eq(table.community, community))
			.limit(1);

		if (!row) return null;

		return {
			community: row.community,
			pdsEndpoint: row.pdsEndpoint,
			identifier: row.identifier,
			source: row.source,
			connectedBy: row.connectedBy,
			needsReauthAt: row.needsReauthAt,
			handOver:
				row.handedOverBy && row.handOverExpiresAt
					? { handedOverBy: row.handedOverBy, expiresAt: row.handOverExpiresAt }
					: null,
			createdAt: row.createdAt,
		};
	}

	async has(community: string): Promise<boolean> {
		if (this.hosts.has(community) && this.confirmed.get(community)) return true;
		if ((await this.describe(community)) === null) return false;

		this.confirmed.set(community, true);

		return true;
	}

	async load(community: string): Promise<StoredCredentials | null> {
		const table = this.deps.tables.communityCredentials;

		const [row] = await this.deps.db
			.select()
			.from(table)
			.where(eq(table.community, community))
			.limit(1);

		if (!row || row.source === "oauth") return null;
		if (!row.passwordCiphertextBase64 || !row.passwordNonceBase64) return null;

		const password = await this.deps.secrets
			.open({
				ciphertextBase64: row.passwordCiphertextBase64,
				nonceBase64: row.passwordNonceBase64,
			})
			.catch(() => null);

		if (password === null) return null;

		return {
			community: row.community,
			pdsEndpoint: row.pdsEndpoint,
			identifier: row.identifier,
			password,
			source: row.source,
		};
	}

	async forget(community: string): Promise<void> {
		this.hosts.delete(community);

		const record = await this.describe(community);

		if (record?.source === "oauth") {
			await this.deps.oauth?.revoke?.(community).catch(() => undefined);
		}

		await this.deps.db
			.delete(this.deps.tables.communityCredentials)
			.where(eq(this.deps.tables.communityCredentials.community, community));

		this.changed(community);
	}

	evict(community: string): void {
		this.changed(community);
	}

	dropSession(community: string): void {
		this.hosts.delete(community);
		this.confirmed.delete(community);
	}

	private changed(community: string): void {
		this.dropSession(community);
		this.deps.onChanged?.(community);
	}

	async markNeedsReauth(community: string): Promise<void> {
		this.hosts.delete(community);

		const table = this.deps.tables.communityCredentials;

		await this.deps.db
			.update(table)
			.set({ needsReauthAt: this.now().toISOString() })
			.where(eq(table.community, community));

		this.changed(community);
		this.deps.log?.("credentials.needsReauth", { community });
	}

	connect(community: string): Promise<CommunityHost> {
		const existing = this.hosts.get(community);

		if (existing) return existing;

		const pending = this.openHost(community).catch((error: unknown) => {
			this.hosts.delete(community);

			throw error;
		});

		this.hosts.set(community, pending);

		return pending;
	}

	async session(community: string): Promise<HostSession> {
		return (await this.connect(community)).session;
	}

	private async login(credentials: StoredCredentials): Promise<CommunityHost> {
		const pds = this.clientFor(credentials.pdsEndpoint);

		const session = await pds.login({
			identifier: credentials.identifier,
			password: credentials.password,
		});

		return { pds, session };
	}

	private reauthRequired(community: string, cause?: unknown): CommunityCredentialError {
		return new CommunityCredentialError(
			community,
			"reauthRequired",
			`${community} needs its owner to sign in again before the AppView can act for it`,
			cause === undefined ? undefined : { cause },
		);
	}

	private async openOAuth(record: CredentialRecord): Promise<CommunityHost> {
		if (record.needsReauthAt) throw this.reauthRequired(record.community);

		if (!this.deps.oauth) {
			throw new CommunityCredentialError(
				record.community,
				"recoveryUnavailable",
				"host sign-in is not configured on this AppView, so it cannot act for this community",
			);
		}

		try {
			return await this.deps.oauth.open(record.community);
		} catch (error) {
			if (!(error instanceof HostAuthorizationLost)) throw error;

			await this.markNeedsReauth(record.community);

			throw this.reauthRequired(record.community, error);
		}
	}

	private async openHost(community: string): Promise<CommunityHost> {
		const host = await this.openBareHost(community);
		const hostHeaders = this.deps.hostHeaders;

		if (!hostHeaders) return host;

		return {
			pds: host.pds,
			session: sessionWithHostHeaders(host.session, host.pds.service, hostHeaders),
		};
	}

	private async openBareHost(community: string): Promise<CommunityHost> {
		const record = await this.describe(community);

		if (record?.source === "oauth") return this.openOAuth(record);
		if (record?.needsReauthAt) throw this.reauthRequired(community);

		const stored = await this.load(community);

		if (!stored) return this.login(await this.recover(community));

		try {
			return await this.login(stored);
		} catch (error) {
			if (!isCredentialRejection(error)) throw error;

			this.deps.log?.("credentials.rejected", { community });

			return this.login(await this.recover(community, stored));
		}
	}

	async recover(community: string, stored?: StoredCredentials): Promise<StoredCredentials> {
		if (stored && stored.pdsEndpoint !== this.deps.pds.service) {
			throw new CommunityCredentialError(
				community,
				"recoveryUnavailable",
				`${community} is hosted on ${stored.pdsEndpoint}, so this AppView cannot reset its password`,
			);
		}

		if (await this.handOvers.movedAway(community)) {
			await this.markNeedsReauth(community);

			throw this.reauthRequired(community);
		}

		const admin = this.deps.admin;

		if (!admin) {
			throw new CommunityCredentialError(
				community,
				"recoveryUnavailable",
				"no PDS admin password is configured, so this community's access cannot be repaired",
			);
		}

		return this.passwordLock(community, async () => {
			const current = await this.load(community);

			if (current && current.password !== stored?.password) return current;

			return this.resetPassword(admin, community, stored);
		});
	}

	private async resetPassword(
		admin: PdsAdmin,
		community: string,
		stored?: StoredCredentials,
	): Promise<StoredCredentials> {
		const blockedUntil = this.nextAttemptAt.get(community) ?? 0;

		if (Date.now() < blockedUntil) {
			throw new CommunityCredentialError(
				community,
				"unrecoverable",
				`recovery for ${community} is backing off until ${new Date(blockedUntil).toISOString()}`,
			);
		}

		this.nextAttemptAt.set(community, Date.now() + RECOVERY_COOLDOWN_MS);

		const info = await admin.getAccountInfo(community).catch((cause: unknown) => {
			throw new CommunityCredentialError(
				community,
				"unrecoverable",
				`the PDS does not know about ${community}, so its password cannot be reset`,
				{ cause },
			);
		});

		const password = generatePassword();

		try {
			await admin.updateAccountPassword(community, password);
		} catch (cause) {
			this.nextAttemptAt.set(community, Date.now() + UNRECOVERABLE_BACKOFF_MS);

			throw new CommunityCredentialError(
				community,
				"unrecoverable",
				`resetting the password for ${community} failed`,
				{ cause },
			);
		}

		const recovered: StoredCredentials = {
			community,
			pdsEndpoint: stored?.pdsEndpoint ?? this.deps.pds.service,
			identifier: info.handle ?? stored?.identifier ?? community,
			password,
			source: stored?.source ?? "provisioned",
		};

		await this.store(recovered);
		this.deps.log?.("credentials.recovered", { community });

		return recovered;
	}

	handOver(
		community: string,
		request: { email: string; handedOverBy: string; ttlMs?: number },
	): Promise<HandOverResult> {
		return this.handOvers.start(community, request);
	}

	expireHandOvers(): Promise<ExpiredHandOvers> {
		return this.handOvers.expire();
	}

	hostChanged(community: string): Promise<boolean> {
		return this.handOvers.hostChanged(community);
	}
}
