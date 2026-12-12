import { randomUUID } from "node:crypto";
import { InvalidRequestError } from "@atproto/xrpc-server";
import { asDatetime, asDid, asUri, social } from "@colibri-social/lexicons";
import { and, eq } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { route } from "../route.js";
import { isAbandonedAdoption } from "./abandoned-adoption.js";
import { handleHandOverHost } from "./hand-over.js";
import {
	handleDeleteHostRateLimitKey,
	handleSetHostRateLimitKey,
	rateLimitKeyViewOf,
} from "./host-rate-limit-key.js";
import {
	appReturnLink,
	communityNotFound,
	hostedByColibri,
	requireAdmin,
	settle,
} from "./hosting-access.js";
import type { RouteDeps } from "./types.js";

type HostingView = social.colibri.beta.community.getHosting.HostingView;

const SIGNED_IN_TIMEOUT_MS = 5 * 60 * 1000;

const resolveAccount = async (ctx: AppContext, identifier: string): Promise<string> => {
	const trimmed = identifier.trim().replace(/^@/, "");

	if (trimmed.startsWith("did:")) return trimmed;

	try {
		return await ctx.identity.resolveHandle(trimmed.toLowerCase());
	} catch {
		throw new InvalidRequestError(`could not find an account called ${trimmed}`, "InvalidRequest");
	}
};

export const handleAuthorizeHost = async (
	ctx: AppContext,
	caller: string,
	input: {
		identifier: string;
		intent: string;
		community?: string;
		name?: string;
		description?: string;
		requiresApprovalToJoin?: boolean;
		returnTo?: string;
	},
): Promise<social.colibri.beta.community.authorizeHost.$OutputBody> => {
	const hostOAuth = ctx.hostOAuth;

	if (!hostOAuth) {
		throw new InvalidRequestError(
			"this AppView has no host sign-in configured",
			"HostSignInUnavailable",
		);
	}

	let expected: string;

	if (input.intent === "adopt") {
		if (!input.name?.trim()) {
			throw new InvalidRequestError("a new community needs a name", "InvalidRequest");
		}

		expected = await resolveAccount(ctx, input.identifier);

		if (expected === caller) {
			throw new InvalidRequestError(
				"a community needs its own account, separate from the one you are signed in with",
				"HostIsSignedInAccount",
			);
		}

		if (
			(await ctx.loader.community(expected)) &&
			!(await isAbandonedAdoption(ctx, expected, caller))
		) {
			throw new InvalidRequestError(`${expected} is already a community here`, "AlreadyExists");
		}
	} else if (input.intent === "reconnect") {
		if (!input.community) {
			throw new InvalidRequestError("reconnecting needs the community", "InvalidRequest");
		}

		await requireAdmin(ctx, input.community, caller);
		expected = input.community;
	} else {
		throw new InvalidRequestError(`unknown intent ${input.intent}`, "InvalidRequest");
	}

	const id = randomUUID();
	const now = new Date().toISOString();
	const returnTo = appReturnLink(input.returnTo);

	const details =
		input.intent === "adopt"
			? {
					name: input.name?.trim(),
					description: input.description,
					requiresApprovalToJoin: input.requiresApprovalToJoin,
				}
			: {};

	await ctx.database.db.insert(ctx.database.tables.hostAuthorizations).values({
		id,
		actor: caller,
		intent: input.intent,
		identifier: input.identifier.trim(),
		community: expected,
		input:
			input.intent === "adopt" || returnTo
				? {
						...details,
						...(returnTo ? { returnTo } : {}),
					}
				: null,
		status: "pending",
		failure: null,
		result: null,
		createdAt: now,
		updatedAt: now,
	});

	let url: URL;

	try {
		url = await hostOAuth.authorize(expected, id);
	} catch (error) {
		await settle(ctx, id, { status: "failed", failure: "failed" });

		throw new InvalidRequestError(
			error instanceof Error
				? `could not start signing in to ${input.identifier} (${error.message})`
				: `could not start signing in to ${input.identifier}`,
			"UpstreamFailure",
		);
	}

	return { authorizeUrl: asUri(url.toString()), request: id };
};

export const handleGetHostAuthorization = async (
	ctx: AppContext,
	caller: string,
	request: string,
): Promise<social.colibri.beta.community.getHostAuthorization.$OutputBody> => {
	const table = ctx.database.tables.hostAuthorizations;

	const [row] = await ctx.database.db
		.select()
		.from(table)
		.where(and(eq(table.id, request), eq(table.actor, caller)))
		.limit(1);

	if (!row) {
		throw new InvalidRequestError("no sign-in exists with that request", "RequestNotFound");
	}

	if (row.status === "signedIn" && Date.now() - Date.parse(row.updatedAt) > SIGNED_IN_TIMEOUT_MS) {
		ctx.log.warn({ community: row.community }, "hostSignIn.setupTimedOut");
		await settle(ctx, row.id, { status: "failed", failure: "failed" });

		return { status: "failed", failure: "failed" };
	}

	const wrongAccount = row.failure?.startsWith("wrongAccount:");

	return {
		status: row.status,
		...(row.result ? { community: asDid(row.result) } : {}),
		...(row.failure ? { failure: wrongAccount ? "wrongAccount" : row.failure } : {}),
		...(wrongAccount ? { signedInAs: row.failure?.slice("wrongAccount:".length) } : {}),
	};
};

const settledRecord = async (ctx: AppContext, community: string) => {
	const record = await ctx.credentials.describe(community);

	if (!record?.handOver) return record;
	if (!(await ctx.credentials.hostChanged(community))) return record;

	ctx.log.info({ community }, "community.hostChanged");

	return ctx.credentials.describe(community);
};

export const handleGetHosting = async (
	ctx: AppContext,
	caller: string,
	community: string,
): Promise<{ hosting: HostingView }> => {
	await requireAdmin(ctx, community, caller);

	const record = await settledRecord(ctx, community);

	if (!record) throw communityNotFound();

	const colibri = hostedByColibri(ctx, record);
	const rateLimitKey = colibri ? null : await ctx.rateLimitKeys.view(community);

	return {
		hosting: {
			kind: colibri ? "colibri" : "own",
			account: record.identifier,
			server: asUri(record.pdsEndpoint),
			needsSignIn: record.needsReauthAt !== null,
			connectedAt: asDatetime(record.createdAt),
			...(record.connectedBy ? { connectedBy: asDid(record.connectedBy) } : {}),
			...(record.needsReauthAt ? { needsSignInSince: asDatetime(record.needsReauthAt) } : {}),
			...(record.handOver ? { handOverExpiresAt: asDatetime(record.handOver.expiresAt) } : {}),
			...(rateLimitKey ? { rateLimitKey: rateLimitKeyViewOf(rateLimitKey) } : {}),
		},
	};
};

export const registerHostingRoutes = ({ server, ctx, auth }: RouteDeps): void => {
	route(server, social.colibri.beta.community.authorizeHost, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleAuthorizeHost(ctx, caller.credentials.did, input.body),
		}),
	});

	route(server, social.colibri.beta.community.getHostAuthorization, {
		auth: auth.required,
		handler: async ({ params, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleGetHostAuthorization(ctx, caller.credentials.did, params.request),
		}),
	});

	route(server, social.colibri.beta.community.getHosting, {
		auth: auth.required,
		handler: async ({ params, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleGetHosting(ctx, caller.credentials.did, params.community),
		}),
	});

	route(server, social.colibri.beta.community.setHostRateLimitKey, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleSetHostRateLimitKey(ctx, caller.credentials.did, input.body),
		}),
	});

	route(server, social.colibri.beta.community.deleteHostRateLimitKey, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleDeleteHostRateLimitKey(ctx, caller.credentials.did, input.body),
		}),
	});

	route(server, social.colibri.beta.community.handOverHost, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleHandOverHost(ctx, caller.credentials.did, input.body),
		}),
	});
};
