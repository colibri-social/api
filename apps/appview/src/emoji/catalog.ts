import { type EmojiRegistry, emojiRegistry } from "@colibri-social/emoji";
import type { social } from "@colibri-social/lexicons";
import { and, eq, inArray } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";

type EmojiView = social.colibri.beta.emoji.defs.EmojiView;
type PackView = social.colibri.beta.emoji.defs.PackView;
export type CatalogView = social.colibri.beta.emoji.defs.CatalogView;

export const emojiUri = (owner: string, collection: string, rkey: string) => {
	return `at://${owner}/${collection}/${rkey}`;
};

export const parseEmojiUri = (
	uri: string,
): { owner: string; collection: string; rkey: string } | null => {
	if (!uri.startsWith("at://")) return null;

	const [owner, collection, rkey] = uri.slice(5).split("/");

	if (!owner || !collection || !rkey) return null;

	return { owner, collection, rkey };
};

type ItemRow = {
	uri: string;
	cid: string | null;
	provider: string;
	owner: string;
	value: Record<string, unknown>;
};

const emojiViewOf = (row: ItemRow, registry: EmojiRegistry): EmojiView[] => {
	const parsed = registry.get(row.provider)?.parseItem(row.value);

	if (!parsed) return [];

	return [
		{
			uri: row.uri,
			...(row.cid ? { cid: row.cid } : {}),
			provider: row.provider,
			owner: row.owner,
			...parsed,
		} as EmojiView,
	];
};

export const loadEmojis = async (
	ctx: BaseContext,
	owner: string,
	keys: readonly { collection: string; rkey: string }[],
	registry: EmojiRegistry = emojiRegistry,
): Promise<EmojiView[]> => {
	if (keys.length === 0) return [];

	const { db, tables } = ctx.database;

	const rows = await db
		.select()
		.from(tables.emojiItems)
		.where(
			and(
				eq(tables.emojiItems.owner, owner),
				inArray(tables.emojiItems.rkey, [...new Set(keys.map((key) => key.rkey))]),
			),
		);

	const wanted = new Set(keys.map((key) => `${key.collection}/${key.rkey}`));

	return rows
		.filter((row) => wanted.has(`${row.collection}/${row.rkey}`))
		.flatMap((row) => emojiViewOf(row, registry));
};

export const loadCatalog = async (
	ctx: BaseContext,
	owner: string,
	registry: EmojiRegistry = emojiRegistry,
): Promise<CatalogView> => {
	const { db, tables } = ctx.database;

	const [itemRows, packRows, membershipRows] = await Promise.all([
		db.select().from(tables.emojiItems).where(eq(tables.emojiItems.owner, owner)),
		db.select().from(tables.emojiPacks).where(eq(tables.emojiPacks.owner, owner)),
		db.select().from(tables.emojiPackItems).where(eq(tables.emojiPackItems.owner, owner)),
	]);

	const emojis = itemRows
		.flatMap((row) => emojiViewOf(row, registry))
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name));

	const known = new Set<string>(emojis.map((emoji) => emoji.uri));

	const memberships = [...membershipRows].sort(
		(a, b) => a.createdAt.localeCompare(b.createdAt) || a.rkey.localeCompare(b.rkey),
	);

	const packs = packRows
		.flatMap((row): PackView[] => {
			const parsed = registry.get(row.provider)?.parsePack?.(row.value);

			if (!parsed) return [];

			const members = [
				...new Set(
					memberships
						.filter((entry) => entry.pack === row.uri && known.has(entry.subject))
						.map((entry) => entry.subject),
				),
			];

			return [
				{
					uri: row.uri,
					provider: row.provider,
					owner: row.owner,
					name: parsed.name,
					...(parsed.description ? { description: parsed.description } : {}),
					emojis: members,
					createdAt: parsed.createdAt,
				} as PackView,
			];
		})
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name));

	return { owner, emojis, packs } as CatalogView;
};
