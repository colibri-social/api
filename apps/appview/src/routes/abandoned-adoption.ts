import { type CommunityHost, communitySpaceUris } from "@colibri-social/community";
import { SERVICE_FRAGMENTS, serviceId } from "@colibri-social/identity";
import { SPACE_TYPES } from "@colibri-social/lexicons";
import { XrpcError } from "@colibri-social/space";
import { and, desc, eq, ne } from "drizzle-orm";
import type { AppContext } from "../context.js";

export const isAbandonedAdoption = async (
	ctx: AppContext,
	community: string,
	actor: string,
	currentRequest?: string,
): Promise<boolean> => {
	if (await ctx.credentials.has(community)) return false;

	const table = ctx.database.tables.hostAuthorizations;

	const scope = currentRequest
		? and(eq(table.community, community), ne(table.id, currentRequest))
		: eq(table.community, community);

	const [latest] = await ctx.database.db
		.select({
			actor: table.actor,
			intent: table.intent,
			status: table.status,
		})
		.from(table)
		.where(scope)
		.orderBy(desc(table.createdAt))
		.limit(1);

	return latest?.actor === actor && latest.intent === "adopt" && latest.status === "failed";
};

const COMMUNITY_SPACE_TYPES = Object.values(SPACE_TYPES).filter(
	(type) => type !== SPACE_TYPES.actorPreferences,
);

const managedByUs = async (
	host: CommunityHost,
	space: string,
	managingApp: string,
): Promise<boolean> => {
	try {
		const { policy } = await host.pds.getSpace(host.session, space);

		return policy.$type === "com.atproto.managedspace.policy" && policy.managingApp === managingApp;
	} catch (error) {
		return error instanceof XrpcError && error.code === "SpaceNotFound";
	}
};

export const leftoverIsOurs = async (
	ctx: AppContext,
	community: string,
	host: CommunityHost,
): Promise<boolean> => {
	const managingApp = serviceId(ctx.config.APPVIEW_DID, SERVICE_FRAGMENTS.appview);
	const spaces = new Set(await communitySpaceUris(ctx.database, community));

	const listings = await Promise.all(
		COMMUNITY_SPACE_TYPES.map((spaceType) =>
			host.pds.listSpaces(host.session, { spaceDid: community, spaceType }),
		),
	);

	for (const listing of listings) {
		for (const entry of listing.spaces) spaces.add(entry.space);
	}

	for (const space of spaces) {
		if (!(await managedByUs(host, space, managingApp))) return false;
	}

	return true;
};
