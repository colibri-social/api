import { OAuthCallbackError } from "@atproto/oauth-client-node";
import {
	communitySpaceUris,
	type ProvisionedCommunity,
	ProvisioningRefused,
} from "@colibri-social/community";
import { MissingKemKeyError } from "@colibri-social/identity";
import { SPACE_TYPES } from "@colibri-social/lexicons";
import { XrpcError } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import type { Request, Response, Router } from "express";
import type { AppContext } from "../context.js";
import { backfillDefaultRole } from "../heal.js";
import {
	clusterRequestLock,
	HOST_OAUTH_PATHS,
	type HostOAuth,
	type HostSignIn,
} from "../host-oauth.js";
import { ActorViews } from "../views/actor.js";
import { CommunityViews } from "../views/community.js";
import { isAbandonedAdoption, leftoverIsOurs } from "./abandoned-adoption.js";
import { asyncHandler } from "./async-handler.js";
import { announceCommunityCreated } from "./community-provision.js";
import { rollBackAdoption } from "./host-adopt-rollback.js";
import { appReturnLink, type HostSignInFailure, markSignedIn, settle } from "./hosting-access.js";

const CALLBACK_LOCK_WAIT_MS = 90_000;

const FORWARDED_TO_APPVIEW = /com\.atproto\.space\..*(#|%23)bsky_appview/;

const spacesUnsupported = (error: unknown): boolean => {
	if (!(error instanceof XrpcError)) return false;
	if (error.status === 501 || error.code === "MethodNotImplemented") return true;

	return FORWARDED_TO_APPVIEW.test(error.message);
};

const missingKemKey = async (
	ctx: AppContext,
	did: string,
): Promise<HostSignInFailure | undefined> => {
	try {
		await ctx.identity.kemKeyFor(did);

		return undefined;
	} catch (error) {
		if (error instanceof MissingKemKeyError) return "spacesUnsupported";

		ctx.log.warn({ community: did, err: error }, "hostSignIn.kemCheckFailed");

		return "failed";
	}
};

const unsupportedHost = (
	ctx: AppContext,
	did: string,
	error: unknown,
): { failure: HostSignInFailure } => {
	ctx.log.warn({ community: did, err: error }, "hostSignIn.spacesUnsupported");

	return { failure: "spacesUnsupported" };
};

const finishAdopt = async (
	ctx: AppContext,
	row: typeof ctx.database.tables.hostAuthorizations.$inferSelect,
	signIn: HostSignIn,
): Promise<{ failure?: HostSignInFailure; result?: string }> => {
	const did = signIn.session.did;

	if (await ctx.loader.community(did)) {
		if (!(await isAbandonedAdoption(ctx, did, row.actor, row.id))) {
			return { failure: "alreadyHosts" };
		}

		if (!(await leftoverIsOurs(ctx, did, signIn.host))) {
			ctx.log.warn({ community: did }, "hostSignIn.leftoverManagedElsewhere");

			return { failure: "alreadyHosts" };
		}

		ctx.log.info({ community: did }, "hostSignIn.clearingAbandonedAdoption");
		await rollBackAdoption(ctx, did, signIn.host);
	}

	const input = {
		name: row.input?.name ?? signIn.host.session.handle,
		description: row.input?.description,
		requiresApprovalToJoin: row.input?.requiresApprovalToJoin,
	};

	let provisioned: ProvisionedCommunity;

	const startedAt = Date.now();

	try {
		provisioned = await ctx.provisioner.adoptAuthorized(signIn.host, {
			did,
			...input,
			creator: row.actor,
		});
	} catch (error) {
		if (error instanceof ProvisioningRefused && error.reason === "alreadyASpaceCommunity") {
			return { failure: "alreadyHosts" };
		}

		if (error instanceof ProvisioningRefused) {
			await ctx.credentials.forget(did).catch(() => undefined);
		} else {
			await rollBackAdoption(ctx, did, signIn.host).catch((rollbackError: unknown) =>
				ctx.log.warn({ community: did, err: rollbackError }, "hostSignIn.rollbackFailed"),
			);
		}

		if (spacesUnsupported(error)) return unsupportedHost(ctx, did, error);

		ctx.log.warn({ community: did, err: error }, "hostSignIn.adoptFailed");

		return { failure: "failed" };
	}

	ctx.log.info({ community: did, durationMs: Date.now() - startedAt }, "hostSignIn.adopted");

	await announceCommunityCreated(
		ctx,
		new CommunityViews(ctx, new ActorViews(ctx)),
		row.actor,
		provisioned,
		input,
	).catch((error: unknown) =>
		ctx.log.warn({ community: did, err: error }, "hostSignIn.announceFailed"),
	);

	return { result: did };
};

const finishReconnect = async (
	ctx: AppContext,
	row: typeof ctx.database.tables.hostAuthorizations.$inferSelect,
	signIn: HostSignIn,
): Promise<{ failure?: HostSignInFailure; result?: string }> => {
	const community = signIn.session.did;

	try {
		await signIn.host.pds.listSpaces(signIn.host.session, {
			spaceDid: community,
			spaceType: SPACE_TYPES.communityProfile,
		});
	} catch (error) {
		if (spacesUnsupported(error)) return unsupportedHost(ctx, community, error);

		throw error;
	}

	await ctx.credentials.storeOAuth({
		community,
		pdsEndpoint: signIn.host.pds.service,
		identifier: signIn.host.session.handle,
		connectedBy: row.actor,
	});

	for (const space of await communitySpaceUris(ctx.database, community)) ctx.sync.wake(space);

	void backfillDefaultRole(ctx, community).catch((error: unknown) =>
		ctx.log.warn({ community, err: error }, "hostSignIn.backfillFailed"),
	);

	return { result: community };
};

export const finishSignIn = async (
	ctx: AppContext,
	signIn: HostSignIn,
): Promise<{ id: string; failure?: HostSignInFailure }> => {
	const table = ctx.database.tables.hostAuthorizations;

	const [row] = await ctx.database.db
		.select()
		.from(table)
		.where(eq(table.id, signIn.request))
		.limit(1);

	if (row?.status !== "pending" && row?.status !== "signedIn") {
		return { id: signIn.request, failure: "failed" };
	}

	if (row.community && signIn.session.did !== row.community) {
		if (!(await ctx.credentials.has(signIn.session.did))) {
			await ctx.hostOAuth?.revoke(signIn.session.did).catch(() => undefined);
		}

		const failure = `wrongAccount:${signIn.host.session.handle}`;

		await ctx.database.db
			.update(table)
			.set({ status: "failed", failure, updatedAt: new Date().toISOString() })
			.where(eq(table.id, row.id));

		return { id: row.id, failure: "wrongAccount" };
	}

	const kemFailure = await missingKemKey(ctx, signIn.session.did);

	const outcome = kemFailure
		? { failure: kemFailure }
		: row.intent === "adopt"
			? await finishAdopt(ctx, row, signIn)
			: await finishReconnect(ctx, row, signIn);

	await settle(ctx, row.id, {
		status: outcome.failure ? "failed" : "done",
		failure: outcome.failure,
		result: outcome.result,
	});

	return { id: row.id, failure: outcome.failure };
};

const RETURN_PAGE = (title: string, body: string) => {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#080808;color:#fafafa;font:16px/1.5 system-ui,sans-serif}
main{max-width:420px;padding:24px;text-align:center}
h1{font-size:22px;margin:0 0 8px}
p{margin:0;color:#a1a1a1}
</style>
</head>
<body><main><h1>${title}</h1><p>${body}</p></main></body>
</html>`;
};

const storedReturnLink = async (
	ctx: AppContext,
	id: string | undefined,
): Promise<string | undefined> => {
	if (!id) return undefined;

	const table = ctx.database.tables.hostAuthorizations;

	const [row] = await ctx.database.db
		.select({ input: table.input })
		.from(table)
		.where(eq(table.id, id))
		.limit(1);

	return appReturnLink(row?.input?.returnTo);
};

type CallbackOutcome =
	| { status: "signedIn"; id: string }
	| { status: "failed"; id?: string; failure: HostSignInFailure };

const returnTo = (
	ctx: AppContext,
	res: Response,
	outcome: CallbackOutcome,
	appLink?: string,
): void => {
	const target = appLink ?? ctx.config.HOST_OAUTH_RETURN_URL;
	const failure = outcome.status === "failed" ? outcome.failure : undefined;

	if (target) {
		const url = new URL(target);

		if (outcome.id) url.searchParams.set("hostRequest", outcome.id);

		url.searchParams.set("hostStatus", outcome.status);

		if (failure) url.searchParams.set("hostFailure", failure);

		res.redirect(303, url.toString());

		return;
	}

	res
		.status(failure ? 400 : 200)
		.type("html")
		.send(
			failure
				? RETURN_PAGE("Signing in didn't work", "Go back to Colibri to see what happened.")
				: RETURN_PAGE("You're signed in", "Go back to Colibri. You can close this tab."),
		);
};

const returnUsed = (ctx: AppContext, res: Response): void => {
	ctx.log.info({}, "hostSignIn.callbackReused");

	const target = ctx.config.HOST_OAUTH_RETURN_URL;

	if (target) {
		res.redirect(303, target);

		return;
	}

	res
		.status(200)
		.type("html")
		.send(
			RETURN_PAGE(
				"This sign-in already went through",
				"Go back to Colibri to see how it went. You can close this tab.",
			),
		);
};

const requestedAccount = async (ctx: AppContext, request: string): Promise<string | null> => {
	const table = ctx.database.tables.hostAuthorizations;

	const [row] = await ctx.database.db
		.select({ community: table.community })
		.from(table)
		.where(eq(table.id, request))
		.limit(1);

	return row?.community ?? null;
};

const completeCallback = async (
	ctx: AppContext,
	hostOAuth: HostOAuth,
	params: URLSearchParams,
	res: Response,
): Promise<void> => {
	let signIn: HostSignIn;

	try {
		signIn = await hostOAuth.callback(params);
	} catch (error) {
		const request = error instanceof OAuthCallbackError ? error.state : undefined;

		const failure: HostSignInFailure =
			params.get("error") === "access_denied" ? "cancelled" : "failed";

		if (request) await settle(ctx, request, { status: "failed", failure });
		if (failure === "failed") ctx.log.warn({ err: error }, "hostSignIn.callbackRejected");

		returnTo(
			ctx,
			res,
			{ status: "failed", id: request ?? undefined, failure },
			await storedReturnLink(ctx, request ?? undefined),
		);

		return;
	}

	await markSignedIn(ctx, signIn.request);

	returnTo(
		ctx,
		res,
		{ status: "signedIn", id: signIn.request },
		await storedReturnLink(ctx, signIn.request),
	);

	await finishSignIn(ctx, signIn).catch(async (error: unknown) => {
		ctx.log.warn({ err: error }, "hostSignIn.finishFailed");
		await settle(ctx, signIn.request, { status: "failed", failure: "failed" });
	});
};

const readingOwnWrites = (ctx: AppContext): AppContext => {
	return { ...ctx, database: { ...ctx.database, db: ctx.database.primary } };
};

export const mountHostOAuthRoutes = (shared: AppContext, app: Router): void => {
	const ctx = readingOwnWrites(shared);

	app.get(HOST_OAUTH_PATHS.metadata, (_req: Request, res: Response) => {
		if (!ctx.hostOAuth) {
			res.status(404).json({ error: "NotFound", message: "host sign-in is not configured" });

			return;
		}

		res.json(ctx.hostOAuth.clientMetadata);
	});

	app.get(HOST_OAUTH_PATHS.jwks, (_req: Request, res: Response) => {
		if (!ctx.hostOAuth) {
			res.status(404).json({ error: "NotFound", message: "host sign-in is not configured" });

			return;
		}

		res.json(ctx.hostOAuth.jwks);
	});

	app.get(
		HOST_OAUTH_PATHS.callback,
		asyncHandler(ctx, "hostSignIn.callbackFailed", async (req: Request, res: Response) => {
			const hostOAuth = ctx.hostOAuth;

			if (!hostOAuth) {
				returnTo(ctx, res, { status: "failed", failure: "failed" });

				return;
			}

			const params = new URLSearchParams(req.originalUrl.split("?")[1] ?? "");
			const request = await hostOAuth.pendingRequest(params);

			if (!request) {
				returnUsed(ctx, res);

				return;
			}

			const account = await requestedAccount(ctx, request);
			const lock = clusterRequestLock(ctx.database, { waitMs: CALLBACK_LOCK_WAIT_MS });

			try {
				await lock(`host-sign-in:${account ?? request}`, async () => {
					if (!(await hostOAuth.pendingRequest(params))) {
						returnUsed(ctx, res);

						return;
					}

					await completeCallback(ctx, hostOAuth, params, res);
				});
			} catch (error) {
				if (res.headersSent) throw error;

				ctx.log.warn({ err: error }, "hostSignIn.callbackLockFailed");
				await settle(ctx, request, { status: "failed", failure: "failed" });

				returnTo(
					ctx,
					res,
					{ status: "failed", id: request, failure: "failed" },
					await storedReturnLink(ctx, request),
				);
			}
		}),
	);
};
