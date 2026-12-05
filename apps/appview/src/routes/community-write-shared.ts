import { InvalidRequestError } from "@atproto/xrpc-server";
import type { Permission } from "@colibri-social/lexicons";
import type { AppContext } from "../context.js";

export const communityNotFound = () => {
	return new InvalidRequestError("no community exists at that identifier", "CommunityNotFound");
};

export const forbidden = (permission: Permission) => {
	return new InvalidRequestError(
		`the requesting user lacks the ${permission} permission`,
		"Forbidden",
	);
};

export const requireCommunity = async (ctx: AppContext, community: string) => {
	const row = await ctx.loader.community(community);

	if (!row) throw communityNotFound();

	return row;
};
