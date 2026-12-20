import type { CommunityWriter } from "@colibri-social/community";
import { type EmojiRegistry, emojiRegistry, type PackCapableProvider } from "@colibri-social/emoji";
import { nextTid } from "@colibri-social/space";
import type { AppContext } from "../../context.js";
import { announceEmoji } from "../../emoji/library.js";
import { toXrpcError } from "../../errors.js";
import {
	fail,
	loadItem,
	loadPack,
	membershipsOf,
	type PackView,
	packIn,
	put,
	remove,
	requireManager,
	requirePackName,
	requirePackProvider,
	requireProvider,
	tracked,
} from "./shared.js";

const writeMemberships = async (
	ctx: AppContext,
	writer: CommunityWriter,
	community: string,
	provider: PackCapableProvider,
	pack: string,
	emojis: readonly string[],
	registry: EmojiRegistry,
) => {
	const createdAt = new Date().toISOString();

	for (const subject of [...new Set(emojis)]) {
		await put(
			ctx,
			writer,
			community,
			provider.buildMembership({ rkey: nextTid(), subject, pack, createdAt }),
			registry,
		);
	}
};

const requireEmojis = async (ctx: AppContext, community: string, uris: readonly string[]) => {
	for (const uri of uris) await loadItem(ctx, community, uri);
};

export const handleCreatePack = async (
	ctx: AppContext,
	writer: CommunityWriter,
	actor: string,
	input: {
		community: string;
		name: string;
		description?: string;
		emojis: string[];
		provider?: string;
	},
	registry: EmojiRegistry = emojiRegistry,
): Promise<{ pack: PackView }> => {
	try {
		const { community } = input;

		await requireManager(ctx, community, actor);

		const provider = requirePackProvider(requireProvider(registry, input.provider));
		const name = requirePackName(input.name);

		await tracked(ctx, community, registry);
		await requireEmojis(ctx, community, input.emojis);

		const description = input.description?.trim();

		const uri = await put(
			ctx,
			writer,
			community,
			provider.buildPack({
				rkey: nextTid(),
				name,
				...(description ? { description } : {}),
				createdAt: new Date().toISOString(),
			}),
			registry,
		);

		await writeMemberships(ctx, writer, community, provider, uri, input.emojis, registry);

		const catalog = await announceEmoji(ctx, community, "community", registry);

		return { pack: packIn(catalog, uri) };
	} catch (error) {
		throw toXrpcError(error);
	}
};

export const handleUpdatePack = async (
	ctx: AppContext,
	writer: CommunityWriter,
	actor: string,
	input: {
		community: string;
		pack: string;
		name?: string;
		description?: string;
		emojis?: string[];
	},
	registry: EmojiRegistry = emojiRegistry,
): Promise<{ pack: PackView }> => {
	try {
		const { community } = input;

		await requireManager(ctx, community, actor);
		await tracked(ctx, community, registry);

		const row = await loadPack(ctx, community, input.pack);
		const provider = requirePackProvider(requireProvider(registry, row.provider));
		const current = provider.parsePack(row.value);

		if (!current) throw fail("PackNotFound", "the pack record is unreadable");

		if (input.name !== undefined || input.description !== undefined) {
			const name = input.name !== undefined ? requirePackName(input.name) : current.name;

			const description =
				input.description !== undefined ? input.description.trim() : current.description;

			const built = provider.buildPack({
				rkey: row.rkey,
				name,
				...(description ? { description } : {}),
				createdAt: current.createdAt,
			});

			const kept = Object.fromEntries(
				Object.entries(row.value).filter(([key]) => key !== "description"),
			);

			await put(
				ctx,
				writer,
				community,
				{ ...built, record: { ...kept, ...built.record } },
				registry,
			);
		}

		if (input.emojis !== undefined) {
			await requireEmojis(ctx, community, input.emojis);

			const existing = (await membershipsOf(ctx, community, "pack", row.uri)).sort(
				(a, b) => a.createdAt.localeCompare(b.createdAt) || a.rkey.localeCompare(b.rkey),
			);

			const next = [...new Set(input.emojis)];

			const unchanged =
				existing.length === next.length &&
				existing.every((membership, index) => membership.subject === next[index]);

			if (!unchanged) {
				for (const membership of existing) {
					await remove(ctx, writer, community, membership, registry);
				}

				await writeMemberships(ctx, writer, community, provider, row.uri, next, registry);
			}
		}

		const catalog = await announceEmoji(ctx, community, "community", registry);

		return { pack: packIn(catalog, row.uri) };
	} catch (error) {
		throw toXrpcError(error);
	}
};

export const handleDeletePack = async (
	ctx: AppContext,
	writer: CommunityWriter,
	actor: string,
	input: { community: string; pack: string },
	registry: EmojiRegistry = emojiRegistry,
): Promise<Record<string, never>> => {
	try {
		const { community } = input;

		await requireManager(ctx, community, actor);
		await tracked(ctx, community, registry);

		const row = await loadPack(ctx, community, input.pack);

		for (const membership of await membershipsOf(ctx, community, "pack", row.uri)) {
			await remove(ctx, writer, community, membership, registry);
		}

		await remove(ctx, writer, community, { collection: row.collection, rkey: row.rkey }, registry);

		await announceEmoji(ctx, community, "community", registry);

		return {};
	} catch (error) {
		throw toXrpcError(error);
	}
};
