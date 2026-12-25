import { type ActorAuthz, has } from "@colibri-social/community";
import { parseSpaceRef } from "@colibri-social/space";
import { and, eq } from "drizzle-orm";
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

export const hidesModerated = async (
	ctx: BaseContext,
	viewer: string,
	community: string,
): Promise<boolean> => {
	const { db, tables } = ctx.database;
	const { actorSettings, spaceModerations } = tables;

	const [[override], [settings]] = await Promise.all([
		db
			.select({ hides: spaceModerations.hideModeratedMessages })
			.from(spaceModerations)
			.where(and(eq(spaceModerations.did, viewer), eq(spaceModerations.community, community)))
			.limit(1),
		db
			.select({ client: actorSettings.clientPreferences })
			.from(actorSettings)
			.where(eq(actorSettings.did, viewer))
			.limit(1),
	]);

	return override?.hides ?? settings?.client?.hideModeratedMessages ?? false;
};

export const previewsHidden = async (
	ctx: BaseContext,
	space: string,
	viewer: string,
	authz: ActorAuthz,
	hides = () => hidesModerated(ctx, viewer, authz.community),
): Promise<boolean> => {
	const { seesHidden } = await readPolicy(ctx, space, viewer, authz);

	return seesHidden && !(await hides());
};
