import { sniffMimeType } from "@colibri-social/blobs";
import type { CommunityWriter } from "@colibri-social/community";
import { type EmojiRegistry, emojiRegistry } from "@colibri-social/emoji";
import { nextTid } from "@colibri-social/space";
import type { AppContext } from "../../context.js";
import { announceEmoji } from "../../emoji/library.js";
import { toXrpcError } from "../../errors.js";
import {
	assertNameFree,
	type EmojiView,
	emojiIn,
	fail,
	loadItem,
	loadPack,
	membershipsOf,
	put,
	readImage,
	remove,
	requireManager,
	requireName,
	requirePackProvider,
	requireProvider,
	tracked,
} from "./shared.js";

export const handleUploadEmoji = async (
	ctx: AppContext,
	writer: CommunityWriter,
	actor: string,
	params: { community: string; name: string; pack?: string; provider?: string },
	body: AsyncIterable<Uint8Array> | Uint8Array,
	registry: EmojiRegistry = emojiRegistry,
): Promise<{ emoji: EmojiView }> => {
	try {
		const { community } = params;

		await requireManager(ctx, community, actor);

		const name = requireName(params.name);
		const provider = requireProvider(registry, params.provider);

		await tracked(ctx, community, registry);
		await assertNameFree(ctx, community, name);

		const pack = params.pack ? await loadPack(ctx, community, params.pack) : null;
		const packProvider = pack ? requirePackProvider(provider) : null;

		if (pack && pack.provider !== provider.id) {
			throw fail("UnsupportedProvider", "the pack belongs to a different emoji provider");
		}

		const bytes = await readImage(body, provider.maxImageBytes);

		if (bytes.byteLength === 0) throw fail("UnsupportedImage", "the body is empty");

		let mimeType: string;

		try {
			mimeType = await sniffMimeType(bytes);
		} catch {
			throw fail("UnsupportedImage", "the bytes are not a recognised image");
		}

		if (!provider.imageTypes.has(mimeType)) {
			throw fail("UnsupportedImage", `${mimeType} is not an accepted emoji image type`);
		}

		const image = await writer.uploadBlob(community, bytes, mimeType);
		const createdAt = new Date().toISOString();
		const item = provider.buildItem({ name, image, createdAt, newKey: nextTid });
		const uri = await put(ctx, writer, community, item, registry);

		if (pack && packProvider) {
			await put(
				ctx,
				writer,
				community,
				packProvider.buildMembership({ rkey: nextTid(), subject: uri, pack: pack.uri, createdAt }),
				registry,
			);
		}

		const catalog = await announceEmoji(ctx, community, "community", registry);

		return { emoji: emojiIn(catalog, uri) };
	} catch (error) {
		throw toXrpcError(error);
	}
};

export const handleRenameEmoji = async (
	ctx: AppContext,
	writer: CommunityWriter,
	actor: string,
	input: { community: string; emoji: string; name: string },
	registry: EmojiRegistry = emojiRegistry,
): Promise<{ emoji: EmojiView }> => {
	try {
		const { community } = input;

		await requireManager(ctx, community, actor);

		const name = requireName(input.name);

		await tracked(ctx, community, registry);

		const row = await loadItem(ctx, community, input.emoji);
		const provider = requireProvider(registry, row.provider);

		await assertNameFree(ctx, community, name, row.uri);

		const renamed = provider.renameItem({ rkey: row.rkey, record: row.value, name });
		const uri = await put(ctx, writer, community, renamed, registry);

		if (uri !== row.uri) {
			const memberships = await membershipsOf(ctx, community, "subject", row.uri);

			if (memberships.length > 0) {
				const packProvider = requirePackProvider(provider);

				for (const membership of memberships) {
					await put(
						ctx,
						writer,
						community,
						packProvider.buildMembership({
							rkey: membership.rkey,
							subject: uri,
							pack: membership.pack,
							createdAt: membership.createdAt,
						}),
						registry,
					);
				}
			}

			await remove(
				ctx,
				writer,
				community,
				{ collection: row.collection, rkey: row.rkey },
				registry,
			);
		}

		const catalog = await announceEmoji(ctx, community, "community", registry);

		return { emoji: emojiIn(catalog, uri) };
	} catch (error) {
		throw toXrpcError(error);
	}
};

export const handleDeleteEmoji = async (
	ctx: AppContext,
	writer: CommunityWriter,
	actor: string,
	input: { community: string; emoji: string },
	registry: EmojiRegistry = emojiRegistry,
): Promise<Record<string, never>> => {
	try {
		const { community } = input;

		await requireManager(ctx, community, actor);
		await tracked(ctx, community, registry);

		const row = await loadItem(ctx, community, input.emoji);

		for (const membership of await membershipsOf(ctx, community, "subject", row.uri)) {
			await remove(ctx, writer, community, membership, registry);
		}

		await remove(ctx, writer, community, { collection: row.collection, rkey: row.rkey }, registry);

		await announceEmoji(ctx, community, "community", registry);

		return {};
	} catch (error) {
		throw toXrpcError(error);
	}
};
