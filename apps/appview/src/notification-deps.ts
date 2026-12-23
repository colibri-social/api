import type { ChannelState, ThreadState } from "@colibri-social/community";
import { decideSpaceAccess } from "@colibri-social/community";
import type { NotificationDeps } from "@colibri-social/notifications";
import { isChannelSpace, isThreadSpace, spaceContextFor } from "@colibri-social/projections";
import { actorBlocked } from "./blocklist/blocklist.js";
import type { BaseContext } from "./context-base.js";
import { labelSources } from "./views/channel-policy.js";

export type SpaceStates = { channel: ChannelState | null; thread: ThreadState | null };

export const mayReadStates = async (
	ctx: BaseContext,
	space: { spaceType: string; community: string },
	states: SpaceStates,
	did: string,
): Promise<boolean> => {
	if (!states.channel) return false;

	const authz = await ctx.loader.authz(space.community, did);

	return decideSpaceAccess({
		spaceType: space.spaceType,
		authz,
		visibility: { profileIsPublic: false },
		channel: states.channel,
		thread: states.thread,
	}).authorized;
};

const mayReadSpace = async (ctx: BaseContext, space: string, did: string): Promise<boolean> => {
	const context = spaceContextFor(space);

	if (!context?.community) return true;
	if (!isChannelSpace(context) && !isThreadSpace(context)) return true;

	const states = await ctx.loader.spaceStates(context.uri, context.spaceType);

	return mayReadStates(
		ctx,
		{ spaceType: context.spaceType, community: context.community },
		states,
		did,
	);
};

export const notificationDeps = (ctx: BaseContext): NotificationDeps => {
	return {
		db: ctx.database.db,
		tables: ctx.database.tables,
		now: () => new Date().toISOString(),
		mayRead: async (space, did) => {
			if (await actorBlocked(ctx, did, "notification")) return false;

			return mayReadSpace(ctx, space, did);
		},
		usesOtherAppviews: (dids) => ctx.deliveries.elsewhere(dids),
		labelSources: (community) => labelSources(ctx, community),
		movedCache: ctx.movedCache,
	};
};
