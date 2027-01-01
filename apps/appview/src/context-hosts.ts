import type { Database } from "@colibri-social/appview-db";
import { CommunityCredentials, RateLimitKeys, type SecretBox } from "@colibri-social/community";
import type { IdentityResolver } from "@colibri-social/identity";
import {
	DidDocumentSpaceHostResolver,
	PdsAdmin,
	PdsClient,
	parseSpaceRef,
	SpaceClient,
	SpaceCredentials,
} from "@colibri-social/space";
import type { Config } from "./config.js";
import { clusterRequestLock, HostOAuth } from "./host-oauth.js";
import { localRouteFetch } from "./local-route.js";
import type { Logger } from "./logger.js";
import { originRouteFetch } from "./outbound-fetch.js";
import { rememberedCredentials } from "./remembered-credentials.js";
import { drizzleCredentialStorage, drizzleNotifyTokens } from "./stores.js";
import { appviewUserAgent, withUserAgent } from "./user-agent.js";

export type HostAccessDeps = {
	config: Config;
	log: Logger;
	database: Database;
	secrets: SecretBox;
	identity: IdentityResolver;
	identityFetch: { fetch?: typeof globalThis.fetch };
};

export const authorityOf = (space: string): string | null => {
	try {
		return parseSpaceRef(space).authority;
	} catch {
		return null;
	}
};

export const createHostAccess = async ({
	config,
	log,
	database,
	secrets,
	identity,
	identityFetch,
}: HostAccessDeps) => {
	const pdsFetch = config.PDS_LOCAL_URL
		? localRouteFetch({
				publicUrl: config.PDS_URL,
				localUrl: config.PDS_LOCAL_URL,
				onFallback: (error) => log.warn({ err: error }, "pds.localUnreachable"),
			})
		: config.PDS_ORIGIN_HOST
			? withUserAgent(
					originRouteFetch({
						publicUrl: config.PDS_URL,
						originHost: config.PDS_ORIGIN_HOST,
						onFallback: (error) => log.warn({ err: error }, "pds.originUnreachable"),
					}),
					appviewUserAgent(config.PUBLIC_URL),
				)
			: undefined;

	const pdsFetchOption = pdsFetch ? { fetch: pdsFetch } : {};

	const pds = new PdsClient({
		service: config.PDS_URL,
		...pdsFetchOption,
	});

	const admin = config.PDS_ADMIN_PASSWORD
		? new PdsAdmin(pds.xrpc, { password: config.PDS_ADMIN_PASSWORD })
		: null;

	const hosts = new DidDocumentSpaceHostResolver({
		...identityFetch,
		plcUrl: config.PLC_URL,
	});

	const clustered = Boolean(config.NODE_ID);

	const primaryGate = {
		confirmed: async (): Promise<boolean> => {
			return !clustered;
		},
	};

	const credentialPeers = {
		changed: (_community: string): void => {},
	};

	let hostOAuth: HostOAuth | null = null;

	const rateLimitKeys = new RateLimitKeys({
		db: database.db,
		tables: database.tables,
		secrets,
		log: (event, detail) => log.warn(detail, event),
	});

	const passwordLock = clusterRequestLock(database);

	const credentials = new CommunityCredentials({
		db: database.db,
		tables: database.tables,
		secrets,
		pds,
		admin,
		hostHeaders: rateLimitKeys,
		oauth: {
			open: async (community) => {
				if (!hostOAuth) throw new Error("host sign-in is not configured");

				return hostOAuth.open(community);
			},
			revoke: async (community) => {
				await hostOAuth?.revoke(community);
			},
		},
		currentHost: (community) => hosts.refresh(community),
		passwordLock: (community, work) => passwordLock(`password:${community}`, work),
		onChanged: (community) => credentialPeers.changed(community),
		log: (event, detail) => log.warn(detail, event),
	});

	hostOAuth = config.HOST_OAUTH_PRIVATE_KEY
		? await HostOAuth.create({
				database,
				secrets,
				publicUrl: config.PUBLIC_URL,
				privateKey: config.HOST_OAUTH_PRIVATE_KEY,
				keyId: config.HOST_OAUTH_KEY_ID,
				plcUrl: config.PLC_URL,
				allowHttp: config.NODE_ENV !== "production",
				handleOf: async (did) => (await identity.resolveDid(did)).handle ?? did,
				mayRefresh: () => primaryGate.confirmed(),
				log,
				onLost: (community) => {
					void credentials
						.markNeedsReauth(community)
						.catch((error: unknown) => log.warn({ community, err: error }, "hostOAuth.markFailed"));
				},
			})
		: null;

	const notifyTokens = drizzleNotifyTokens(database);

	const spaceCredentials = new SpaceCredentials({
		hosts,
		storage: rememberedCredentials(drizzleCredentialStorage(database)),
		delegation: async (space) => delegationFor(space),
		notify: async (space) => ({
			endpoint: config.PUBLIC_URL,
			token: await notifyTokens.tokenFor(space),
		}),
		renewBeforeSeconds: 120,
		hostHeaders: rateLimitKeys,
		...pdsFetchOption,
	});

	const spaceClient = new SpaceClient({
		hosts,
		credentials: spaceCredentials,
		kemKeys: identity,
		hostHeaders: rateLimitKeys,
		...pdsFetchOption,
	});

	async function delegationFor(space: string): Promise<string | null> {
		const authority = authorityOf(space);

		if (!authority) return null;
		if (!(await credentials.has(authority))) return null;

		const host = await credentials.connect(authority);

		return host.pds.getDelegationToken(host.session, space);
	}

	return {
		clustered,
		primaryGate,
		credentialPeers,
		pds,
		admin,
		hosts,
		rateLimitKeys,
		credentials,
		hostOAuth,
		notifyTokens,
		spaceCredentials,
		spaceClient,
	};
};
