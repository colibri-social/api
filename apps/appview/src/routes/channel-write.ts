import { InvalidRequestError } from "@atproto/xrpc-server";
import {
	type ActorAuthz,
	type CommunityWriter,
	has,
	toChannelState,
} from "@colibri-social/community";
import {
	COLLECTIONS,
	type PermissionOverrideShape,
	SPACE_TYPES,
	social,
} from "@colibri-social/lexicons";
import { parseSpaceRef } from "@colibri-social/space";
import { and, eq } from "drizzle-orm";
import { categoryEvent, channelEvent } from "../announce.js";
import {
	failureCode,
	loadChannelPlacements,
	mergeVisibleOrder,
	reconcileChannelOrder,
	repairCategoryOrder,
	sameOrder,
	writeCategoryOrder,
} from "../category-order.js";
import type { AppContext } from "../context.js";
import { toXrpcError } from "../errors.js";
import { route } from "../route.js";
import { ActorViews } from "../views/actor.js";
import { type ChannelScopeContext, type ChannelView, CommunityViews } from "../views/community.js";
import {
	assertKeepsView,
	authorizeOverrideWrite,
	currentOverrides,
	keepCreatorView,
	overridesRecordFields,
} from "./permission-overrides.js";
import { currentUncategorizedOrder, writeCommunitySettings } from "./settings.js";
import type { RouteDeps } from "./types.js";

type ChannelRow = Awaited<ReturnType<typeof loadChannelRow>>;

const communityNotFound = () => {
	return new InvalidRequestError("no community exists at that identifier", "CommunityNotFound");
};

const categoryNotFound = () => {
	return new InvalidRequestError("no category exists at that record key", "CategoryNotFound");
};

const channelNotFound = (channel: string) => {
	return new InvalidRequestError(`no channel matches ${channel}`, "ChannelNotFound");
};

const forbidden = (message: string) => {
	return new InvalidRequestError(message, "Forbidden");
};

const invalidRequest = (message: string) => {
	return new InvalidRequestError(message, "InvalidRequest");
};

const requireCommunity = async (ctx: AppContext, community: string) => {
	const row = await ctx.loader.community(community);

	if (!row) throw communityNotFound();

	return row;
};

const requirePermission = async (
	ctx: AppContext,
	community: string,
	actor: string,
	permission: "channel.create" | "channel.update" | "channel.delete",
) => {
	const authz = await ctx.loader.authz(community, actor);

	if (!has(authz, permission)) throw forbidden(`you lack the ${permission} permission`);

	return authz;
};

const loadCategoryRow = async (ctx: AppContext, community: string, rkey: string) => {
	const [row] = await ctx.database.db
		.select()
		.from(ctx.database.tables.categories)
		.where(
			and(
				eq(ctx.database.tables.categories.community, community),
				eq(ctx.database.tables.categories.rkey, rkey),
			),
		)
		.limit(1);

	return row ?? null;
};

async function loadChannelRow(ctx: AppContext, space: string) {
	const [row] = await ctx.database.db
		.select()
		.from(ctx.database.tables.channels)
		.where(eq(ctx.database.tables.channels.space, space))
		.limit(1);

	return row ?? null;
}

const LEGACY_CLEARED = {
	ownerOnly: false,
	allowedRoles: [],
	allowedMembers: [],
	visibleToRoles: [],
	visibleToMembers: [],
};

const scopeContext = async (
	ctx: AppContext,
	community: string,
	category: string | null,
): Promise<ChannelScopeContext> => {
	const [scope, roles] = await Promise.all([
		ctx.loader.categoryScope(community, category),
		ctx.loader.roles(community),
	]);

	return { category: scope, roles };
};

const existingOverrides = async (
	ctx: AppContext,
	community: string,
	row: NonNullable<ChannelRow>,
) => {
	const roles = await ctx.loader.roles(community);

	const roleOverrides = roles.flatMap((role) =>
		role.channelOverrides
			.filter((override) => override.channel === row.skey)
			.map((override) => ({ role: role.rkey, override })),
	);

	return currentOverrides(row.permissionOverrides ?? null, row, roles, {
		postingKeys:
			row.spaceType === SPACE_TYPES.channelVoice
				? ["voice.connect", "message.send", "message.react"]
				: ["message.send", "message.react"],
		roleOverrides,
	});
};

const categoriesListing = async (ctx: AppContext, community: string, skey: string) => {
	const rows = await ctx.database.db
		.select()
		.from(ctx.database.tables.categories)
		.where(eq(ctx.database.tables.categories.community, community));

	return rows.filter((row) => row.channelOrder.includes(skey));
};

const dropFromCategories = async (
	ctx: AppContext,
	writer: CommunityWriter,
	community: string,
	skey: string,
): Promise<void> => {
	const placements = await loadChannelPlacements(ctx, community);

	placements.delete(skey);

	for (const category of await categoriesListing(ctx, community, skey)) {
		await writeCategoryOrder(
			writer,
			community,
			category,
			reconcileChannelOrder(category.rkey, category.channelOrder, placements),
		);

		ctx.announce.toCommunity(community, categoryEvent("update", community, category.rkey));
	}
};

const writeUncategorizedOrder = async (
	ctx: AppContext,
	writer: CommunityWriter,
	community: string,
	place: (order: string[]) => string[],
): Promise<string[]> => {
	const order = place(await currentUncategorizedOrder(ctx, community));

	await writeCommunitySettings(ctx, writer, community, { channelOrder: order });

	return order;
};

const withoutChannel = (skey: string) => {
	return (order: string[]) => order.filter((entry) => entry !== skey);
};

const appendChannel = (skey: string) => {
	return (order: string[]) => [...withoutChannel(skey)(order), skey];
};

export const handleCreateChannel = async (
	ctx: AppContext,
	writer: CommunityWriter,
	communities: CommunityViews,
	community: string,
	actor: string,
	input: {
		type: string;
		name: string;
		category?: string;
		description?: string;
		permissionOverrides?: readonly PermissionOverrideShape[];
	},
): Promise<{ channel: ChannelView }> => {
	try {
		await requireCommunity(ctx, community);

		const authz = await requirePermission(ctx, community, actor, "channel.create");

		const category = input.category ? await loadCategoryRow(ctx, community, input.category) : null;

		if (input.category && !category) throw categoryNotFound();

		const requested = input.permissionOverrides
			? await authorizeOverrideWrite(ctx, community, authz, [], input.permissionOverrides)
			: [];

		const permissionOverrides = keepCreatorView(
			authz,
			requested,
			await ctx.loader.categoryScope(community, category?.rkey ?? null),
		);

		const host = await ctx.credentials.connect(community);

		const space = await ctx.provisioner.createChannelSpace(host, community, input.type);

		await writer.put(community, {
			space,
			collection: COLLECTIONS.channel,
			rkey: "self",
			record: {
				$type: COLLECTIONS.channel,
				name: input.name,
				...(input.description ? { description: input.description } : {}),
				permissionOverrides,
			},
		});

		const skey = space.split("/").pop() as string;

		let position = 0;

		if (category) {
			const placements = await loadChannelPlacements(ctx, community);

			const order = reconcileChannelOrder(category.rkey, category.channelOrder, placements).filter(
				(entry) => entry !== skey,
			);

			await writeCategoryOrder(writer, community, category, [...order, skey]);

			position = order.length;
		} else {
			const order = await writeUncategorizedOrder(ctx, writer, community, appendChannel(skey));

			position = order.length - 1;
		}

		const row = {
			space,
			community,
			spaceType: input.type,
			skey,
			name: input.name,
			description: input.description ?? null,
			category: category?.rkey ?? null,
			position,
			ownerOnly: false,
			allowedRoles: [],
			allowedMembers: [],
			visibleToRoles: [],
			visibleToMembers: [],
			linkEmbeds: null,
			migratedFrom: null,
			permissionOverrides,
		};

		return {
			channel: communities.channel(row, authz, await scopeContext(ctx, community, row.category)),
		};
	} catch (error) {
		throw toXrpcError(error);
	}
};

export const handleUpdateChannel = async (
	ctx: AppContext,
	writer: CommunityWriter,
	communities: CommunityViews,
	actor: string,
	space: string,
	input: {
		name?: string;
		description?: string;
		category?: string;
		removeCategory?: boolean;
		linkEmbeds?: boolean;
		removeLinkEmbeds?: boolean;
		permissionOverrides?: readonly PermissionOverrideShape[];
	},
): Promise<{ channel: ChannelView }> => {
	try {
		if (input.removeCategory && input.category !== undefined) {
			throw invalidRequest("removeCategory can't be combined with category");
		}

		const existing = await loadChannelRow(ctx, space);

		if (!existing) throw channelNotFound(space);

		const community = parseSpaceRef(space).authority;
		const authz = await requirePermission(ctx, community, actor, "channel.update");

		const permissionOverrides = input.permissionOverrides
			? await authorizeOverrideWrite(
					ctx,
					community,
					authz,
					await existingOverrides(ctx, community, existing),
					input.permissionOverrides,
				)
			: (existing.permissionOverrides ?? null);

		const nextCategory = input.removeCategory ? null : (input.category ?? existing.category);

		if (input.permissionOverrides || nextCategory !== existing.category) {
			const [scopeBefore, scopeAfter] = await Promise.all([
				ctx.loader.categoryScope(community, existing.category),
				ctx.loader.categoryScope(community, nextCategory),
			]);

			assertKeepsView(authz, toChannelState(existing, scopeBefore), {
				...toChannelState(existing, scopeAfter),
				overrides: permissionOverrides,
			});
		}

		let category = existing.category;

		if (input.category !== undefined && input.category !== existing.category) {
			const nextCategory = await loadCategoryRow(ctx, community, input.category);

			if (!nextCategory) throw categoryNotFound();

			const placements = await loadChannelPlacements(ctx, community);
			const previousCategories = await categoriesListing(ctx, community, existing.skey);

			if (existing.category && !previousCategories.some((row) => row.rkey === existing.category)) {
				const previousCategory = await loadCategoryRow(ctx, community, existing.category);

				if (previousCategory) previousCategories.push(previousCategory);
			}

			for (const previousCategory of previousCategories) {
				if (previousCategory.rkey === nextCategory.rkey) continue;

				await writeCategoryOrder(
					writer,
					community,
					previousCategory,
					reconcileChannelOrder(
						previousCategory.rkey,
						previousCategory.channelOrder,
						placements,
					).filter((skey) => skey !== existing.skey),
				);
			}

			await writeCategoryOrder(writer, community, nextCategory, [
				...reconcileChannelOrder(nextCategory.rkey, nextCategory.channelOrder, placements).filter(
					(skey) => skey !== existing.skey,
				),
				existing.skey,
			]);

			category = nextCategory.rkey;
		}

		if (input.removeCategory && existing.category !== null) {
			await dropFromCategories(ctx, writer, community, existing.skey);
			await writeUncategorizedOrder(ctx, writer, community, appendChannel(existing.skey));

			category = null;
		}

		const name = input.name ?? existing.name;
		const description = input.description ?? existing.description ?? undefined;

		const linkEmbeds =
			input.linkEmbeds ?? (input.removeLinkEmbeds ? undefined : (existing.linkEmbeds ?? undefined));

		await writer.put(community, {
			space,
			collection: COLLECTIONS.channel,
			rkey: "self",
			record: {
				$type: COLLECTIONS.channel,
				name,
				...(description ? { description } : {}),
				...overridesRecordFields(permissionOverrides, existing),
				...(linkEmbeds === undefined ? {} : { linkEmbeds }),
				...(existing.migratedFrom ? { migratedFrom: existing.migratedFrom } : {}),
			},
		});

		const row: NonNullable<ChannelRow> = {
			...existing,
			name,
			description: description ?? null,
			category,
			...(permissionOverrides ? LEGACY_CLEARED : {}),
			permissionOverrides,
			linkEmbeds: linkEmbeds ?? null,
		};

		ctx.announce.channelChanged(community, space, "update");

		return {
			channel: communities.channel(row, authz, await scopeContext(ctx, community, row.category)),
		};
	} catch (error) {
		throw toXrpcError(error);
	}
};

export const handleDeleteChannel = async (
	ctx: AppContext,
	writer: CommunityWriter,
	actor: string,
	space: string,
): Promise<Record<string, never>> => {
	try {
		const existing = await loadChannelRow(ctx, space);

		if (!existing) throw channelNotFound(space);

		const community = parseSpaceRef(space).authority;

		await requirePermission(ctx, community, actor, "channel.delete");

		const host = await ctx.credentials.connect(community);

		await ctx.provisioner.deleteChannel(host, space);
		ctx.announce.channelChanged(community, space, "delete");

		const dropOrder = existing.category
			? dropFromCategories(ctx, writer, community, existing.skey)
			: writeUncategorizedOrder(ctx, writer, community, withoutChannel(existing.skey));

		await dropOrder.catch((error: unknown) =>
			ctx.log.warn({ community, space, code: failureCode(error) }, "channel.deleteOrderFailed"),
		);

		return {};
	} catch (error) {
		throw toXrpcError(error);
	}
};

const visibleChannels = async (
	communities: CommunityViews,
	community: string,
	authz: ActorAuthz,
): Promise<Set<string>> => {
	const views = await communities.channels(community, authz);

	return new Set(views.map((channel) => channel.space.split("/").pop() as string));
};

const reorderUncategorized = async (
	ctx: AppContext,
	writer: CommunityWriter,
	communities: CommunityViews,
	community: string,
	authz: ActorAuthz,
	channels: string[],
): Promise<void> => {
	const order = await currentUncategorizedOrder(ctx, community);
	const visible = await visibleChannels(communities, community, authz);
	const next = mergeVisibleOrder(order, visible, channels);

	if (!next) {
		throw invalidRequest(
			"the given channels do not match the current set of channels outside any category",
		);
	}

	if (sameOrder(next, order)) return;

	await writeCommunitySettings(ctx, writer, community, { channelOrder: next });

	const [first] = await ctx.database.db
		.select({ space: ctx.database.tables.channels.space })
		.from(ctx.database.tables.channels)
		.where(
			and(
				eq(ctx.database.tables.channels.community, community),
				eq(ctx.database.tables.channels.skey, next[0] as string),
			),
		)
		.limit(1);

	if (first) ctx.announce.toCommunity(community, channelEvent("update", community, first.space));
};

export const handleReorderChannels = async (
	ctx: AppContext,
	writer: CommunityWriter,
	communities: CommunityViews,
	community: string,
	actor: string,
	category: string | undefined,
	channels: string[],
): Promise<Record<string, never>> => {
	try {
		await requireCommunity(ctx, community);

		const authz = await requirePermission(ctx, community, actor, "channel.update");

		if (category === undefined) {
			await reorderUncategorized(ctx, writer, communities, community, authz, channels);

			return {};
		}

		const existing = await loadCategoryRow(ctx, community, category);

		if (!existing) throw categoryNotFound();

		const { order } = await repairCategoryOrder(ctx, writer, community, existing);

		const visible = await visibleChannels(communities, community, authz);

		const next = mergeVisibleOrder(order, visible, channels);

		if (!next) {
			throw invalidRequest(
				"the given channels do not match the category's current set of channels",
			);
		}

		if (!sameOrder(next, order)) {
			await writeCategoryOrder(writer, community, { ...existing, channelOrder: order }, next);
		}

		return {};
	} catch (error) {
		throw toXrpcError(error);
	}
};

export const registerChannelWriteRoutes = ({ server, ctx, auth }: RouteDeps): void => {
	const actors = new ActorViews(ctx);
	const communities = new CommunityViews(ctx, actors);

	route(server, social.colibri.beta.channel.create, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleCreateChannel(
				ctx,
				ctx.writer,
				communities,
				input.body.community,
				caller.credentials.did,
				{
					type: input.body.type,
					name: input.body.name,
					category: input.body.category,
					description: input.body.description,
					permissionOverrides: input.body.permissionOverrides,
				},
			),
		}),
	});

	route(server, social.colibri.beta.channel.update, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleUpdateChannel(
				ctx,
				ctx.writer,
				communities,
				caller.credentials.did,
				input.body.channel,
				{
					name: input.body.name,
					description: input.body.description,
					category: input.body.category,
					removeCategory: input.body.removeCategory,
					linkEmbeds: input.body.linkEmbeds,
					removeLinkEmbeds: input.body.removeLinkEmbeds,
					permissionOverrides: input.body.permissionOverrides,
				},
			),
		}),
	});

	route(server, social.colibri.beta.channel.delete, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleDeleteChannel(ctx, ctx.writer, caller.credentials.did, input.body.channel),
		}),
	});

	route(server, social.colibri.beta.channel.reorder, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => ({
			encoding: "application/json" as const,
			body: await handleReorderChannels(
				ctx,
				ctx.writer,
				communities,
				input.body.community,
				caller.credentials.did,
				input.body.category,
				input.body.channels,
			),
		}),
	});
};
