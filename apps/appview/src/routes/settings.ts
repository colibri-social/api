import {
	type CommunityWriter,
	type CustomEmojiPolicy,
	customEmojiPolicy,
	type HandleChipPolicy,
	handleChipPolicy,
} from "@colibri-social/community";
import { COLLECTIONS, communitySpaces, SELF } from "@colibri-social/lexicons";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { AppContext } from "../context.js";

export type SettingsPatch = {
	categoryOrder?: readonly string[];
	channelOrder?: readonly string[];
	requiresApprovalToJoin?: boolean;
	linkEmbeds?: boolean;
	overrideUserNameColors?: boolean;
	hideOwnerBadge?: boolean;
	customEmoji?: CustomEmojiPolicy;
	handleChip?: HandleChipPolicy;
	labelers?: readonly string[];
};

export const currentCategoryOrder = async (
	ctx: AppContext,
	community: string,
): Promise<string[]> => {
	const rows = await ctx.database.db
		.select({ rkey: ctx.database.tables.categories.rkey })
		.from(ctx.database.tables.categories)
		.where(eq(ctx.database.tables.categories.community, community))
		.orderBy(asc(ctx.database.tables.categories.position));

	return rows.map((row) => row.rkey);
};

export const currentUncategorizedOrder = async (
	ctx: AppContext,
	community: string,
): Promise<string[]> => {
	const { channels } = ctx.database.tables;

	const rows = await ctx.database.db
		.select({ skey: channels.skey })
		.from(channels)
		.where(and(eq(channels.community, community), isNull(channels.category)))
		.orderBy(asc(channels.position), asc(channels.skey));

	return rows.map((row) => row.skey);
};

export const writeCommunitySettings = async (
	ctx: AppContext,
	writer: CommunityWriter,
	community: string,
	patch: SettingsPatch,
): Promise<void> => {
	const row = await ctx.loader.community(community);

	if (!row) return;

	const categoryOrder = patch.categoryOrder ?? (await currentCategoryOrder(ctx, community));
	const channelOrder = patch.channelOrder ?? (await currentUncategorizedOrder(ctx, community));
	const labelers = patch.labelers ?? row.labelers;
	const overrideUserNameColors = patch.overrideUserNameColors ?? row.overrideUserNameColors;
	const hideOwnerBadge = patch.hideOwnerBadge ?? row.hideOwnerBadge;
	const customEmoji = patch.customEmoji ?? customEmojiPolicy(row.customEmoji);
	const handleChip = patch.handleChip ?? handleChipPolicy(row.handleChip);

	await writer.put(community, {
		space: communitySpaces(community).configuration,
		collection: COLLECTIONS.communitySettings,
		rkey: SELF,
		record: {
			$type: COLLECTIONS.communitySettings,
			categoryOrder: [...categoryOrder],
			...(channelOrder.length ? { channelOrder: [...channelOrder] } : {}),
			requiresApprovalToJoin: patch.requiresApprovalToJoin ?? row.requiresApproval,
			linkEmbeds: patch.linkEmbeds ?? row.linkEmbeds,
			...(overrideUserNameColors ? { overrideUserNameColors: true } : {}),
			...(hideOwnerBadge ? { hideOwnerBadge: true } : {}),
			...(customEmoji !== "all" ? { customEmoji } : {}),
			...(handleChip !== "owner" ? { handleChip } : {}),
			...(labelers.length ? { labelers: [...labelers] } : {}),
		},
	});
};
