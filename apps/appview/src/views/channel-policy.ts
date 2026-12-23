import { type ActorAuthz, has } from "@colibri-social/community";
import { parseSpaceRef } from "@colibri-social/space";
import type { BaseContext } from "../context-base.js";
import type { ActorViews } from "./actor.js";
import type { ReadPolicy } from "./channel.js";

export type ChannelDeps = { ctx: BaseContext; actors: ActorViews };

export const labelSources = async (ctx: BaseContext, community: string): Promise<string[]> => {
	const row = await ctx.loader.community(community);

	return [...new Set([...(row?.labelers ?? []), community])];
};

const seesHidden = async (ctx: BaseContext, authz: ActorAuthz, space: string): Promise<boolean> => {
	const parsed = parseSpaceRef(space);
	const { channel } = await ctx.loader.spaceStates(parsed.uri, parsed.spaceType);

	return has(authz, "label.apply", channel);
};

export const readPolicy = async (
	ctx: BaseContext,
	space: string,
	viewer: string | null,
	authz?: ActorAuthz,
): Promise<ReadPolicy> => {
	const community = parseSpaceRef(space).authority;

	const [row, viewerAuthz] = await Promise.all([
		ctx.loader.community(community),
		viewer ? (authz ?? ctx.loader.authz(community, viewer)) : undefined,
	]);

	return {
		community: row,
		sources: [...new Set([...(row?.labelers ?? []), community])],
		seesHidden: viewerAuthz ? await seesHidden(ctx, viewerAuthz, space) : false,
	};
};
