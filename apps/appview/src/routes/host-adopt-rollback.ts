import { type CommunityHost, communitySpaceUris, purgeCommunity } from "@colibri-social/community";
import { COLLECTIONS, SELF } from "@colibri-social/lexicons";
import { XrpcError } from "@colibri-social/space";
import type { AppContext } from "../context.js";

const isGone = (error: unknown): boolean => {
	return (
		error instanceof XrpcError &&
		(error.code === "SpaceNotFound" || error.code === "RecordNotFound")
	);
};

const attempt = async (call: () => Promise<void>): Promise<boolean> => {
	try {
		await call();

		return true;
	} catch (error) {
		return isGone(error);
	}
};

export const rollBackAdoption = async (
	ctx: AppContext,
	community: string,
	host: CommunityHost,
): Promise<void> => {
	const spaces = await communitySpaceUris(ctx.database, community);
	const leftOnHost: string[] = [];

	for (const space of spaces) {
		const deleted = await attempt(() => host.pds.deleteSpace(host.session, space));

		if (!deleted) leftOnHost.push(space);

		await ctx.spaces.forget(space);
	}

	const hostRecordDeleted = await attempt(() =>
		host.pds.deleteRepoRecord(host.session, {
			collection: COLLECTIONS.communityHost,
			rkey: SELF,
		}),
	);

	await purgeCommunity(ctx.database, community, spaces);
	await ctx.credentials.forget(community).catch(() => undefined);

	if (leftOnHost.length > 0 || !hostRecordDeleted) {
		ctx.log.warn(
			{ community, spaces: leftOnHost, hostRecordDeleted },
			"hostSignIn.rollbackIncomplete",
		);
	}
};
