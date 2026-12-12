import { InvalidRequestError } from "@atproto/xrpc-server";
import { type CredentialRecord, isAdmin } from "@colibri-social/community";
import { and, eq } from "drizzle-orm";
import type { AppContext } from "../context.js";

export type HostSignInFailure =
	| "cancelled"
	| "wrongAccount"
	| "spacesUnsupported"
	| "alreadyHosts"
	| "failed";

const APP_RETURN_PROTOCOLS = new Set(["social.colibri:", "social.colibri.spaces:"]);
const APP_RETURN_PATH = "/host";

export const communityNotFound = () => {
	return new InvalidRequestError("no community exists at that identifier", "CommunityNotFound");
};

export const hostedByColibri = (
	ctx: AppContext,
	record: Pick<CredentialRecord, "source" | "pdsEndpoint">,
): boolean => {
	return (
		record.source !== "oauth" &&
		record.pdsEndpoint.replace(/\/$/, "") === ctx.pds.service.replace(/\/$/, "")
	);
};

export const requireAdmin = async (ctx: AppContext, community: string, caller: string) => {
	const row = await ctx.loader.community(community);

	if (!row) throw communityNotFound();

	const authz = await ctx.loader.authz(community, caller);

	if (!isAdmin(authz)) {
		throw new InvalidRequestError(
			"only an administrator of this community may manage its hosting",
			"Forbidden",
		);
	}

	return row;
};

export const appReturnLink = (value: string | undefined): string | undefined => {
	if (!value) return undefined;

	let url: URL;

	try {
		url = new URL(value);
	} catch {
		return undefined;
	}

	if (!APP_RETURN_PROTOCOLS.has(url.protocol)) return undefined;
	if (url.pathname !== APP_RETURN_PATH || url.host) return undefined;

	return `${url.protocol}${APP_RETURN_PATH}`;
};

export const markSignedIn = async (ctx: AppContext, id: string): Promise<void> => {
	const table = ctx.database.tables.hostAuthorizations;

	await ctx.database.db
		.update(table)
		.set({ status: "signedIn", updatedAt: new Date().toISOString() })
		.where(and(eq(table.id, id), eq(table.status, "pending")));
};

export const settle = async (
	ctx: AppContext,
	id: string,
	outcome: { status: "done" | "failed"; failure?: HostSignInFailure; result?: string },
): Promise<void> => {
	const table = ctx.database.tables.hostAuthorizations;

	await ctx.database.db
		.update(table)
		.set({
			status: outcome.status,
			failure: outcome.failure ?? null,
			result: outcome.result ?? null,
			updatedAt: new Date().toISOString(),
		})
		.where(eq(table.id, id));
};
