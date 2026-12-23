import { type EmojiRegistry, emojiRegistry } from "@colibri-social/emoji";
import { and, eq, getTableColumns, sql, type Table } from "drizzle-orm";
import type { BaseContext } from "../context-base.js";
import { emojiUri } from "./catalog.js";

export type EmojiRecordChange = {
	owner: string;
	collection: string;
	rkey: string;
	cid?: string | null;
	value: Record<string, unknown> | null;
};

type Tables = BaseContext["database"]["tables"];

type ItemRow = Tables["emojiItems"]["$inferInsert"];

type PackRow = Tables["emojiPacks"]["$inferInsert"];

type MembershipRow = Tables["emojiPackItems"]["$inferInsert"];

type RecordKey = { owner: string; collection: string; rkey: string };

type EmojiWrite =
	| { kind: "item"; row: ItemRow }
	| { kind: "pack"; row: PackRow }
	| { kind: "membership"; row: MembershipRow }
	| { kind: "delete"; target: "item" | "pack" | "membership"; key: RecordKey };

export type KnownEmojiRecords = Map<string, string>;

const recordId = (key: Pick<RecordKey, "collection" | "rkey">) => {
	return `${key.collection}/${key.rkey}`;
};

const membershipFingerprint = (row: MembershipRow) => {
	return `${row.pack} ${row.subject} ${row.createdAt}`;
};

const writeFor = (
	change: EmojiRecordChange,
	registry: EmojiRegistry,
	indexedAt: string,
): EmojiWrite | null => {
	const owned = registry.forCollection(change.collection);

	if (!owned) return null;

	const { provider, kind } = owned;
	const key = { owner: change.owner, collection: change.collection, rkey: change.rkey };
	const uri = emojiUri(change.owner, change.collection, change.rkey);

	if (kind === "item") {
		const parsed = change.value ? provider.parseItem(change.value) : null;

		if (!parsed || !change.value) return { kind: "delete", target: "item", key };

		return {
			kind: "item",
			row: {
				...key,
				provider: provider.id,
				uri,
				cid: change.cid ?? null,
				name: parsed.name,
				value: change.value,
				indexedAt,
			},
		};
	}

	if (kind === "pack") {
		const parsed = change.value ? provider.parsePack?.(change.value) : null;

		if (!parsed || !change.value) return { kind: "delete", target: "pack", key };

		return {
			kind: "pack",
			row: {
				...key,
				provider: provider.id,
				uri,
				cid: change.cid ?? null,
				value: change.value,
				indexedAt,
			},
		};
	}

	const parsed = change.value ? provider.parseMembership?.(change.value) : null;

	if (!parsed) return { kind: "delete", target: "membership", key };

	return {
		kind: "membership",
		row: {
			...key,
			provider: provider.id,
			pack: parsed.pack,
			subject: parsed.subject,
			createdAt: parsed.createdAt || indexedAt,
		},
	};
};

const isUnchanged = (write: EmojiWrite, known: KnownEmojiRecords): boolean => {
	if (write.kind === "delete") return !known.has(recordId(write.key));

	const stored = known.get(recordId(write.row));

	if (write.kind === "membership") return stored === membershipFingerprint(write.row);

	return !!write.row.cid && stored === write.row.cid;
};

const excludedSet = (table: Table) => {
	return Object.fromEntries(
		Object.entries(getTableColumns(table)).map(([field, column]) => [
			field,
			sql.raw(`excluded."${column.name}"`),
		]),
	);
};

const lastPerKey = <T extends RecordKey>(rows: readonly T[]): T[] => {
	return [...new Map(rows.map((row) => [recordId(row), row])).values()];
};

const keyOf = (table: Tables["emojiItems" | "emojiPacks" | "emojiPackItems"], key: RecordKey) => {
	return and(
		eq(table.owner, key.owner),
		eq(table.collection, key.collection),
		eq(table.rkey, key.rkey),
	);
};

export const loadKnownEmojiRecords = async (
	ctx: BaseContext,
	owner: string,
): Promise<KnownEmojiRecords> => {
	const { db, tables } = ctx.database;

	const [items, packs, memberships] = await Promise.all([
		db
			.select({
				collection: tables.emojiItems.collection,
				rkey: tables.emojiItems.rkey,
				cid: tables.emojiItems.cid,
			})
			.from(tables.emojiItems)
			.where(eq(tables.emojiItems.owner, owner)),
		db
			.select({
				collection: tables.emojiPacks.collection,
				rkey: tables.emojiPacks.rkey,
				cid: tables.emojiPacks.cid,
			})
			.from(tables.emojiPacks)
			.where(eq(tables.emojiPacks.owner, owner)),
		db.select().from(tables.emojiPackItems).where(eq(tables.emojiPackItems.owner, owner)),
	]);

	return new Map([
		...[...items, ...packs].map((row) => [recordId(row), row.cid ?? ""] as const),
		...memberships.map((row) => [recordId(row), membershipFingerprint(row)] as const),
	]);
};

export const writeEmojiChanges = async (
	ctx: BaseContext,
	changes: readonly EmojiRecordChange[],
	registry: EmojiRegistry = emojiRegistry,
	known?: KnownEmojiRecords,
): Promise<number> => {
	const indexedAt = new Date().toISOString();

	const writes = changes
		.flatMap((change) => writeFor(change, registry, indexedAt) ?? [])
		.filter((write) => !known || !isUnchanged(write, known));

	const { db, tables } = ctx.database;

	const items = lastPerKey(writes.flatMap((write) => (write.kind === "item" ? [write.row] : [])));
	const packs = lastPerKey(writes.flatMap((write) => (write.kind === "pack" ? [write.row] : [])));

	const memberships = lastPerKey(
		writes.flatMap((write) => (write.kind === "membership" ? [write.row] : [])),
	);

	if (items.length > 0) {
		await db
			.insert(tables.emojiItems)
			.values(items)
			.onConflictDoUpdate({
				target: [tables.emojiItems.owner, tables.emojiItems.collection, tables.emojiItems.rkey],
				set: excludedSet(tables.emojiItems),
			});
	}

	if (packs.length > 0) {
		await db
			.insert(tables.emojiPacks)
			.values(packs)
			.onConflictDoUpdate({
				target: [tables.emojiPacks.owner, tables.emojiPacks.collection, tables.emojiPacks.rkey],
				set: excludedSet(tables.emojiPacks),
			});
	}

	if (memberships.length > 0) {
		await db
			.insert(tables.emojiPackItems)
			.values(memberships)
			.onConflictDoUpdate({
				target: [
					tables.emojiPackItems.owner,
					tables.emojiPackItems.collection,
					tables.emojiPackItems.rkey,
				],
				set: excludedSet(tables.emojiPackItems),
			});
	}

	const targets = {
		item: tables.emojiItems,
		pack: tables.emojiPacks,
		membership: tables.emojiPackItems,
	};

	for (const write of writes) {
		if (write.kind === "delete") {
			await db.delete(targets[write.target]).where(keyOf(targets[write.target], write.key));
		}
	}

	return writes.length;
};

export const applyEmojiChange = async (
	ctx: BaseContext,
	change: EmojiRecordChange,
	registry: EmojiRegistry = emojiRegistry,
): Promise<boolean> => {
	if (!registry.forCollection(change.collection)) return false;

	await writeEmojiChanges(ctx, [change], registry);

	return true;
};
