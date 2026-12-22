import { InvalidRequestError, UpstreamFailureError } from "@atproto/xrpc-server";
import { type CommunityWriter, has } from "@colibri-social/community";
import {
	EMOJI_NAME,
	type EmojiProvider,
	type EmojiRegistry,
	PACK_NAME_MAX,
	type PackCapableProvider,
	supportsPacks,
} from "@colibri-social/emoji";
import type { social } from "@colibri-social/lexicons";
import { XrpcError } from "@colibri-social/space";
import { and, eq } from "drizzle-orm";
import type { AppContext } from "../../context.js";
import { ensureEmojiTracked } from "../../emoji/backfill.js";
import { type CatalogView, emojiUri, parseEmojiUri } from "../../emoji/catalog.js";
import { applyEmojiChange } from "../../emoji/writes.js";
import { RetryLaterError } from "../../xrpc-errors.js";

const EMOJI_PERMISSION = "community.manage";

export type EmojiView = CatalogView["emojis"][number];
export type EmojiBatch = social.colibri.beta.emoji.getEmojis.$OutputBody;
export type Owner = NonNullable<EmojiBatch["unreachable"]>[number];
export type PackView = CatalogView["packs"][number];

export const fail = (code: string, message: string) => {
	return new InvalidRequestError(message, code);
};

export const requireManager = async (ctx: AppContext, community: string, actor: string) => {
	if (!(await ctx.loader.community(community))) {
		throw fail("CommunityNotFound", "no community exists at that identifier");
	}

	const authz = await ctx.loader.authz(community, actor);

	if (!has(authz, EMOJI_PERMISSION)) {
		throw fail("Forbidden", `you lack the ${EMOJI_PERMISSION} permission`);
	}
};

export const requireName = (name: string): string => {
	if (!EMOJI_NAME.test(name)) {
		throw fail("InvalidName", "an emoji name is 2 to 32 lowercase letters, digits or underscores");
	}

	return name;
};

export const requirePackName = (name: string): string => {
	const trimmed = name.trim();

	if (!trimmed || trimmed.length > PACK_NAME_MAX) {
		throw fail("InvalidName", `a pack name is 1 to ${PACK_NAME_MAX} characters`);
	}

	return trimmed;
};

export const requireProvider = (registry: EmojiRegistry, id: string | undefined): EmojiProvider => {
	if (id === undefined) return registry.defaultProvider;

	const provider = registry.get(id);

	if (!provider) throw fail("UnsupportedProvider", `${id} is not a supported emoji provider`);

	return provider;
};

export const requirePackProvider = (provider: EmojiProvider): PackCapableProvider => {
	if (!supportsPacks(provider)) {
		throw fail("UnsupportedProvider", `${provider.id} does not support packs`);
	}

	return provider;
};

export const loadItem = async (ctx: AppContext, community: string, uri: string) => {
	const parsed = parseEmojiUri(uri);

	if (parsed?.owner !== community) {
		throw fail("EmojiNotFound", "no emoji of this community has that URI");
	}

	const { db, tables } = ctx.database;

	const [row] = await db
		.select()
		.from(tables.emojiItems)
		.where(
			and(
				eq(tables.emojiItems.owner, community),
				eq(tables.emojiItems.collection, parsed.collection),
				eq(tables.emojiItems.rkey, parsed.rkey),
			),
		)
		.limit(1);

	if (!row) throw fail("EmojiNotFound", "no emoji of this community has that URI");

	return row;
};

export const loadPack = async (ctx: AppContext, community: string, uri: string) => {
	const parsed = parseEmojiUri(uri);

	if (parsed?.owner !== community) {
		throw fail("PackNotFound", "no pack of this community has that URI");
	}

	const { db, tables } = ctx.database;

	const [row] = await db
		.select()
		.from(tables.emojiPacks)
		.where(
			and(
				eq(tables.emojiPacks.owner, community),
				eq(tables.emojiPacks.collection, parsed.collection),
				eq(tables.emojiPacks.rkey, parsed.rkey),
			),
		)
		.limit(1);

	if (!row) throw fail("PackNotFound", "no pack of this community has that URI");

	return row;
};

export const assertNameFree = async (
	ctx: AppContext,
	community: string,
	name: string,
	except?: string,
) => {
	const { db, tables } = ctx.database;

	const rows = await db
		.select({ uri: tables.emojiItems.uri })
		.from(tables.emojiItems)
		.where(and(eq(tables.emojiItems.owner, community), eq(tables.emojiItems.name, name)));

	if (rows.some((row) => row.uri !== except)) {
		throw fail("NameTaken", `this community already has an emoji named ${name}`);
	}
};

export const membershipsOf = async (
	ctx: AppContext,
	community: string,
	column: "pack" | "subject",
	uri: string,
) => {
	const { db, tables } = ctx.database;

	return db
		.select()
		.from(tables.emojiPackItems)
		.where(
			and(
				eq(tables.emojiPackItems.owner, community),
				eq(column === "pack" ? tables.emojiPackItems.pack : tables.emojiPackItems.subject, uri),
			),
		);
};

export const put = async (
	ctx: AppContext,
	writer: CommunityWriter,
	community: string,
	write: { collection: string; rkey: string; record: Record<string, unknown> },
	registry: EmojiRegistry,
) => {
	const result = await writer.putPublic(community, write);

	await applyEmojiChange(
		ctx,
		{ owner: community, ...write, cid: result.cid, value: write.record },
		registry,
	);

	return emojiUri(community, write.collection, write.rkey);
};

export const remove = async (
	ctx: AppContext,
	writer: CommunityWriter,
	community: string,
	{ collection, rkey }: { collection: string; rkey: string },
	registry: EmojiRegistry,
) => {
	await writer.removePublic(community, { collection, rkey });
	await applyEmojiChange(ctx, { owner: community, collection, rkey, value: null }, registry);
};

export const readImage = async (
	source: AsyncIterable<Uint8Array> | Uint8Array,
	maxBytes: number,
): Promise<Uint8Array> => {
	const tooLarge = () => {
		return fail("ImageTooLarge", `an emoji image may not exceed ${maxBytes} bytes`);
	};

	if (source instanceof Uint8Array) {
		if (source.byteLength > maxBytes) throw tooLarge();

		return source;
	}

	const chunks: Uint8Array[] = [];
	let total = 0;

	for await (const chunk of source) {
		total += chunk.byteLength;

		if (total > maxBytes) throw tooLarge();

		chunks.push(chunk);
	}

	const out = new Uint8Array(total);
	let offset = 0;

	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}

	return out;
};

export const tracked = async (ctx: AppContext, owner: string, registry: EmojiRegistry) => {
	try {
		await ensureEmojiTracked(ctx, owner, registry);
	} catch (error) {
		if (error instanceof RetryLaterError) throw error;
		if (error instanceof XrpcError && error.isRateLimited) throw error;

		throw new UpstreamFailureError(
			error instanceof Error ? error.message : "the emoji records could not be read",
			"UpstreamFailure",
		);
	}
};

export const emojiIn = (catalog: CatalogView, uri: string): EmojiView => {
	const emoji = catalog.emojis.find((entry) => entry.uri === uri);

	if (!emoji) throw fail("UploadFailed", "the emoji record could not be read back");

	return emoji;
};

export const packIn = (catalog: CatalogView, uri: string): PackView => {
	const pack = catalog.packs.find((entry) => entry.uri === uri);

	if (!pack) throw fail("PackNotFound", "the pack record could not be read back");

	return pack;
};
