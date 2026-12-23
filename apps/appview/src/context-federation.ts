import type { Secp256k1Keypair } from "@atproto/crypto";
import { createPeerStore, type Database } from "@colibri-social/appview-db";
import type { CommunityCredentials } from "@colibri-social/community";
import { type IdentityResolver, mintServiceAuth } from "@colibri-social/identity";
import type { Config } from "./config.js";
import { createDeclaredStore } from "./federation/declared.js";
import { createDeliveries } from "./federation/deliveries.js";
import { createForwarder } from "./federation/forward.js";
import { createRemoteCommunities } from "./federation/remote-communities.js";
import { createSpaceHosts } from "./federation/space-hosts.js";
import type { Logger } from "./logger.js";

export type FederationDeps = {
	config: Config;
	log: Logger;
	database: Database;
	identity: IdentityResolver;
	credentials: CommunityCredentials;
	keypair: Secp256k1Keypair;
};

export const createFederation = ({
	config,
	log,
	database,
	identity,
	credentials,
	keypair,
}: FederationDeps) => {
	const peers = createPeerStore(database);

	const declaredAppviews = createDeclaredStore({
		database,
		identity,
		clientFor: (endpoint) => credentials.clientFor(endpoint),
	});

	const spaceHosts = createSpaceHosts({
		database,
		identity,
		clientFor: (endpoint) => credentials.clientFor(endpoint),
		self: config.appviewDids,
	});

	const forwarder = createForwarder({
		mint: (audience, lxm) =>
			mintServiceAuth({ issuer: config.APPVIEW_DID, audience, lxm, keypair }),
		allowPrivateAddresses: config.NODE_ENV !== "production",
	});

	const remoteCommunities = createRemoteCommunities({
		hosts: spaceHosts,
		forward: forwarder,
	});

	const deliveries = createDeliveries({
		enabled: config.FEDERATION_ENABLED,
		self: config.appviewDids,
		database,
		declared: declaredAppviews,
		endpointFor: (appview) => identity.serviceEndpointFor(appview, "colibri_appview"),
		forward: forwarder,
		onDropped: (target, method, reason) =>
			log.info({ target, method, reason }, "federation.deliveryDropped"),
	});

	return { peers, declaredAppviews, spaceHosts, forwarder, remoteCommunities, deliveries };
};
