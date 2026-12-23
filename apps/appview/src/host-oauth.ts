import {
	JoseKey,
	NodeOAuthClient,
	type NodeSavedSession,
	type NodeSavedSessionStore,
	type NodeSavedState,
	type NodeSavedStateStore,
	type OAuthClientMetadataInput,
	type OAuthSession,
	requestLocalLock,
	TokenInvalidError,
	TokenRefreshError,
	TokenRevokedError,
} from "@atproto/oauth-client-node";
import type { Database } from "@colibri-social/appview-db";
import {
	type CommunityHost,
	HostAuthorizationLost,
	type OAuthHosts,
	type SecretBox,
} from "@colibri-social/community";
import { emojiRegistry } from "@colibri-social/emoji";
import { COLLECTIONS } from "@colibri-social/lexicons";
import { type Auth, type HostSession, PdsClient } from "@colibri-social/space";
import { eq, lt } from "drizzle-orm";
import { guardedRefreshFetch, saveThroughSwitch } from "./host-refresh.js";
import type { Logger } from "./logger.js";

export const HOST_OAUTH_PATHS = {
	metadata: "/oauth/host/client-metadata.json",
	jwks: "/oauth/host/jwks.json",
	callback: "/oauth/host/callback",
} as const;

const STATE_TTL_MS = 60 * 60 * 1000;

export const hostOAuthScope = (): string => {
	return [
		"atproto",
		"blob:*/*",
		`repo:${COLLECTIONS.communityHost}`,
		...emojiRegistry.collections.map((collection) => `repo:${collection}`),
		"include:social.colibri.beta.permissionHost",
	].join(" ");
};

const hostOAuthMetadata = (publicUrl: string): OAuthClientMetadataInput => {
	const base = publicUrl.replace(/\/$/, "");

	return {
		client_id: `${base}${HOST_OAUTH_PATHS.metadata}`,
		client_name: "Colibri",
		client_uri: base,
		redirect_uris: [`${base}${HOST_OAUTH_PATHS.callback}`],
		jwks_uri: `${base}${HOST_OAUTH_PATHS.jwks}`,
		grant_types: ["authorization_code", "refresh_token"],
		response_types: ["code"],
		scope: hostOAuthScope(),
		application_type: "web",
		token_endpoint_auth_method: "private_key_jwt",
		token_endpoint_auth_signing_alg: "ES256",
		dpop_bound_access_tokens: true,
	} as OAuthClientMetadataInput;
};

const isAuthorizationLost = (error: unknown): boolean => {
	return (
		error instanceof TokenRefreshError ||
		error instanceof TokenRevokedError ||
		error instanceof TokenInvalidError
	);
};

const sealedStore = <V>(
	secrets: SecretBox,
	read: (key: string) => Promise<{ ciphertextBase64: string; nonceBase64: string } | undefined>,
	write: (key: string, sealed: { ciphertextBase64: string; nonceBase64: string }) => Promise<void>,
	remove: (key: string) => Promise<void>,
) => {
	return {
		async get(key: string): Promise<V | undefined> {
			const row = await read(key);

			if (!row) return undefined;

			const plain = await secrets.open(row).catch(() => null);

			return plain === null ? undefined : (JSON.parse(plain) as V);
		},
		async set(key: string, value: V): Promise<void> {
			await write(key, await secrets.seal(JSON.stringify(value)));
		},
		async del(key: string): Promise<void> {
			await remove(key);
		},
	};
};

const sessionStore = (database: Database, secrets: SecretBox): NodeSavedSessionStore => {
	const table = database.tables.hostOauthSessions;

	return sealedStore<NodeSavedSession>(
		secrets,
		async (sub) => {
			const [row] = await database.primary.select().from(table).where(eq(table.sub, sub)).limit(1);

			return row;
		},
		async (sub, sealed) => {
			const row = { sub, ...sealed, updatedAt: new Date().toISOString() };

			await saveThroughSwitch(async () => {
				await database.primary
					.insert(table)
					.values(row)
					.onConflictDoUpdate({ target: table.sub, set: row });
			});
		},
		async (sub) => {
			await database.primary.delete(table).where(eq(table.sub, sub));
		},
	);
};

const stateStore = (database: Database, secrets: SecretBox): NodeSavedStateStore => {
	const table = database.tables.hostOauthStates;

	return sealedStore<NodeSavedState>(
		secrets,
		async (key) => {
			const [row] = await database.primary.select().from(table).where(eq(table.key, key)).limit(1);

			return row;
		},
		async (key, sealed) => {
			const cutoff = new Date(Date.now() - STATE_TTL_MS).toISOString();

			await database.primary.delete(table).where(lt(table.createdAt, cutoff));

			const row = { key, ...sealed, createdAt: new Date().toISOString() };

			await database.primary
				.insert(table)
				.values(row)
				.onConflictDoUpdate({ target: table.key, set: row });
		},
		async (key) => {
			await database.primary.delete(table).where(eq(table.key, key));
		},
	);
};

const requestPath = (input: string | URL | Request): `/${string}` => {
	const { pathname, search } = new URL(input instanceof Request ? input.url : input);

	return `/${pathname.slice(1)}${search}`;
};

export const oauthHostSession = (
	did: string,
	handle: string,
	restore: () => Promise<Pick<OAuthSession, "fetchHandler">>,
	onLost: (error: unknown) => void,
): HostSession => {
	return {
		did,
		handle,
		async run<T>(call: (auth: Auth) => Promise<T>): Promise<T> {
			try {
				const session = await restore();

				const auth: Auth = {
					kind: "fetch",
					fetch: (input, init) => session.fetchHandler(requestPath(input), init),
				};

				return await call(auth);
			} catch (error) {
				if (isAuthorizationLost(error)) {
					onLost(error);

					throw new HostAuthorizationLost(did, { cause: error });
				}

				throw error;
			}
		},
	};
};

type RequestLock = <T>(name: string, fn: () => T | PromiseLike<T>) => Promise<T>;

const REFRESH_LOCK_BASE = 0x636f_0000_0000;
const REFRESH_LOCK_RETRY_MS = 250;
const REFRESH_LOCK_WAIT_MS = 10_000;

export const refreshLockKey = (name: string): number => {
	let hash = 0x811c_9dc5;

	for (let index = 0; index < name.length; index += 1) {
		hash = Math.imul(hash ^ name.charCodeAt(index), 0x0100_0193);
	}

	return REFRESH_LOCK_BASE + (hash >>> 0);
};

export const clusterRequestLock = (
	database: Pick<Database, "advisoryLock">,
	options: { retryMs?: number; waitMs?: number } = {},
): RequestLock => {
	const retryMs = options.retryMs ?? REFRESH_LOCK_RETRY_MS;
	const waitMs = options.waitMs ?? REFRESH_LOCK_WAIT_MS;

	return (name, fn) => {
		return Promise.resolve(
			requestLocalLock(name, async () => {
				const lock = database.advisoryLock(refreshLockKey(name));
				const deadline = Date.now() + waitMs;

				while (!(await lock.tryAcquire())) {
					if (Date.now() >= deadline) {
						throw new Error(`timed out waiting for the cluster lock on ${name}`);
					}

					await new Promise((resolve) => setTimeout(resolve, retryMs));
				}

				try {
					return await fn();
				} finally {
					await lock.release();
				}
			}),
		);
	};
};

export type HostOAuthDeps = {
	database: Database;
	secrets: SecretBox;
	publicUrl: string;
	privateKey: string;
	keyId: string;
	plcUrl: string;
	handleOf: (did: string) => Promise<string>;
	onLost: (community: string) => void;
	mayRefresh: () => Promise<boolean>;
	log: Pick<Logger, "warn">;
	fetch?: typeof fetch;
	allowHttp?: boolean;
};

export type HostSignIn = {
	session: OAuthSession;
	host: CommunityHost;
	request: string;
};

export class HostOAuth implements OAuthHosts {
	private constructor(
		private readonly client: NodeOAuthClient,
		private readonly states: NodeSavedStateStore,
		private readonly deps: HostOAuthDeps,
	) {}

	static async create(deps: HostOAuthDeps): Promise<HostOAuth> {
		const key = await JoseKey.fromImportable(deps.privateKey.replace(/\\n/g, "\n"), deps.keyId);
		const states = stateStore(deps.database, deps.secrets);

		const client = new NodeOAuthClient({
			clientMetadata: hostOAuthMetadata(deps.publicUrl),
			keyset: [key],
			stateStore: states,
			sessionStore: sessionStore(deps.database, deps.secrets),
			requestLock: clusterRequestLock(deps.database),
			plcDirectoryUrl: deps.plcUrl,
			allowHttp: deps.allowHttp ?? false,
			fetch: guardedRefreshFetch(deps.mayRefresh, deps.fetch),
			onSessionDeleted: (community, cause) => {
				if (cause instanceof TokenRevokedError) return;

				deps.log.warn({ community, err: cause }, "hostOAuth.sessionLost");
			},
		});

		return new HostOAuth(client, states, deps);
	}

	get clientMetadata(): unknown {
		return this.client.clientMetadata;
	}

	get jwks(): unknown {
		return this.client.jwks;
	}

	authorize(identifier: string, request: string): Promise<URL> {
		return this.client.authorize(identifier, {
			state: request,
			scope: hostOAuthScope(),
		});
	}

	async pendingRequest(params: URLSearchParams): Promise<string | undefined> {
		const key = params.get("state");

		if (!key) return undefined;

		const saved = await this.states.get(key);

		return saved?.appState ?? undefined;
	}

	async callback(params: URLSearchParams): Promise<HostSignIn> {
		const { session, state } = await this.client.callback(params);

		if (!state) throw new Error("the sign-in came back without its request");

		return { session, host: await this.hostFor(session), request: state };
	}

	async open(community: string): Promise<CommunityHost> {
		let session: OAuthSession;

		try {
			session = await this.client.restore(community, "auto");
		} catch (error) {
			if (isAuthorizationLost(error)) throw new HostAuthorizationLost(community, { cause: error });

			throw error;
		}

		return this.hostFor(session);
	}

	async hasSession(community: string): Promise<boolean> {
		const table = this.deps.database.tables.hostOauthSessions;

		const [row] = await this.deps.database.primary
			.select({ sub: table.sub })
			.from(table)
			.where(eq(table.sub, community))
			.limit(1);

		return row !== undefined;
	}

	async revoke(community: string): Promise<void> {
		await this.client.revoke(community);
	}

	private async hostFor(session: OAuthSession): Promise<CommunityHost> {
		const did = session.did;
		const info = await session.getTokenInfo(false);
		const handle = await this.deps.handleOf(did).catch(() => did);

		return {
			pds: new PdsClient({ service: info.aud.replace(/\/$/, "") }),
			session: oauthHostSession(
				did,
				handle,
				() => this.client.restore(did, "auto"),
				() => void this.reportLost(did),
			),
		};
	}

	private async reportLost(community: string): Promise<void> {
		if (await this.hasSession(community).catch(() => false)) return;

		this.deps.onLost(community);
	}
}
