import { type EmojiRegistry, emojiRegistry } from "@colibri-social/emoji";
import type { social } from "@colibri-social/lexicons";
import { PdsClient, XrpcError } from "@colibri-social/space";
import { HostBackoff, rateLimitDelayMs } from "@colibri-social/space-sync";
import { eq } from "drizzle-orm";
import { actorBlocked } from "../blocklist/blocklist.js";
import type { BaseContext } from "../context-base.js";
import { upstreamRateLimited } from "../xrpc-errors.js";
import { emojiUri, loadEmojis, parseEmojiUri } from "./catalog.js";
import {
	applyEmojiChange,
	type EmojiRecordChange,
	loadKnownEmojiRecords,
	writeEmojiChanges,
} from "./writes.js";

type EmojiView = social.colibri.beta.emoji.defs.EmojiView;

export type EmojiClientFor = (owner: string) => Promise<Pick<PdsClient, "getPublicRecord">>;

const BACKFILL_PAGE = 100;
const BACKFILL_PAGES_MAX = 20;
const ABSENT_TTL_MS = 60_000;
const BACKFILL_STALE_MS = 60 * 60 * 1000;
const REFRESH_RETRY_MS = 15 * 60 * 1000;
const TRACK_RETRY_MS = 60_000;

const backfills = new Map<string, Promise<void>>();
const refreshRetryAt = new Map<string, number>();
const trackFailures = new Map<string, { at: number; error: unknown }>();
const absentUntil = new Map<string, number>();
const hostBackoff = new HostBackoff(() => Date.now());

export const forgetEmojiRefreshes = () => {
	backfills.clear();
	refreshRetryAt.clear();
	trackFailures.clear();
	hostBackoff.clear();
};

export const forgetAbsentEmoji = () => {
	return absentUntil.clear();
};

export const isEmojiTracked = async (ctx: BaseContext, owner: string): Promise<boolean> => {
	const [row] = await ctx.database.db
		.select({ owner: ctx.database.tables.emojiBackfills.owner })
		.from(ctx.database.tables.emojiBackfills)
		.where(eq(ctx.database.tables.emojiBackfills.owner, owner))
		.limit(1);

	return row !== undefined;
};

const isAbsent = (error: unknown): boolean => {
	return error instanceof XrpcError && (error.isNotFound || error.isRepoUnavailable);
};

const listOrEmpty = async (
	pds: PdsClient,
	owner: string,
	collection: string,
	cursor: string | undefined,
) => {
	try {
		return await pds.listPublicRecords<Record<string, unknown>>(owner, collection, {
			limit: BACKFILL_PAGE,
			...(cursor ? { cursor } : {}),
		});
	} catch (error) {
		if (!isAbsent(error)) throw error;

		return { records: [], cursor: undefined };
	}
};

export const pdsClientFor = async (ctx: BaseContext, did: string): Promise<PdsClient> => {
	const service = (await ctx.identity.resolveDid(did)).pds;

	if (!service) throw new Error(`${did} has no PDS in its DID document`);

	if (await actorBlocked(ctx, did, "emoji")) throw new Error(`the PDS of ${did} is blocked here`);

	return new PdsClient({ service });
};

const runBackfill = async (
	ctx: BaseContext,
	owner: string,
	registry: EmojiRegistry,
	client?: PdsClient,
): Promise<void> => {
	const [pds, known] = await Promise.all([
		client ?? pdsClientFor(ctx, owner),
		loadKnownEmojiRecords(ctx, owner),
	]);

	for (const collection of registry.collections) {
		let cursor: string | undefined;

		for (let page = 0; page < BACKFILL_PAGES_MAX; page += 1) {
			const result = await listOrEmpty(pds, owner, collection, cursor);

			const changes = result.records.flatMap((record): EmojiRecordChange[] => {
				const parsed = parseEmojiUri(record.uri);

				if (!parsed) return [];

				return [{ owner, collection, rkey: parsed.rkey, cid: record.cid, value: record.value }];
			});

			await writeEmojiChanges(ctx, changes, registry, known);

			cursor = result.cursor;

			if (!cursor || result.records.length === 0) break;
		}
	}

	const row = { owner, completedAt: new Date().toISOString() };

	await ctx.database.db
		.insert(ctx.database.tables.emojiBackfills)
		.values(row)
		.onConflictDoUpdate({ target: ctx.database.tables.emojiBackfills.owner, set: row });
};

export const backfillEmoji = (
	ctx: BaseContext,
	owner: string,
	registry: EmojiRegistry = emojiRegistry,
	client?: PdsClient,
): Promise<void> => {
	const running = backfills.get(owner);

	if (running) return running;

	const started = runBackfill(ctx, owner, registry, client).finally(() => backfills.delete(owner));

	backfills.set(owner, started);

	return started;
};

export const refreshEmoji = async (
	ctx: BaseContext,
	owner: string,
	registry: EmojiRegistry = emojiRegistry,
	now: number = Date.now(),
): Promise<void> => {
	if (backfills.has(owner) || (refreshRetryAt.get(owner) ?? 0) > now) return;

	try {
		await backfillEmoji(ctx, owner, registry);
		refreshRetryAt.delete(owner);
	} catch (error) {
		refreshRetryAt.set(owner, now + REFRESH_RETRY_MS);

		throw error;
	}
};

export const isEmojiBackfillStale = async (
	ctx: BaseContext,
	owner: string,
	now: number = Date.now(),
): Promise<boolean> => {
	const [row] = await ctx.database.db
		.select({ completedAt: ctx.database.tables.emojiBackfills.completedAt })
		.from(ctx.database.tables.emojiBackfills)
		.where(eq(ctx.database.tables.emojiBackfills.owner, owner))
		.limit(1);

	if (!row) return false;

	return now - new Date(row.completedAt).getTime() > BACKFILL_STALE_MS;
};

export const ensureEmojiTracked = async (
	ctx: BaseContext,
	owner: string,
	registry: EmojiRegistry = emojiRegistry,
): Promise<void> => {
	if (await isEmojiTracked(ctx, owner)) return;

	const failed = trackFailures.get(owner);

	if (failed && Date.now() - failed.at < TRACK_RETRY_MS) throw failed.error;

	let host: string | null = null;

	try {
		const client = await pdsClientFor(ctx, owner);

		host = client.service;

		const waitMs = hostBackoff.remainingMs(host);

		if (waitMs > 0) throw upstreamRateLimited(Math.ceil(waitMs / 1000));

		await backfillEmoji(ctx, owner, registry, client);
		trackFailures.delete(owner);
	} catch (error) {
		const delayMs = rateLimitDelayMs(error);

		if (host && delayMs !== null && hostBackoff.hit(host, delayMs)) {
			ctx.log.warn({ owner, host, retryInMs: delayMs }, "emoji.hostRateLimited");
		}

		trackFailures.set(owner, { at: Date.now(), error });

		throw error;
	}
};

export const fetchMissingEmojis = async (
	ctx: BaseContext,
	owner: string,
	keys: readonly { collection: string; rkey: string }[],
	clientFor: EmojiClientFor,
	registry: EmojiRegistry = emojiRegistry,
	now: number = Date.now(),
): Promise<EmojiView[]> => {
	const wanted = keys.filter((key) => {
		const until = absentUntil.get(emojiUri(owner, key.collection, key.rkey));

		return until === undefined || until <= now;
	});

	if (wanted.length === 0) return [];

	const client = await clientFor(owner);
	const fetched: { collection: string; rkey: string }[] = [];

	for (const key of wanted) {
		const uri = emojiUri(owner, key.collection, key.rkey);
		let record: { cid?: string; value: Record<string, unknown> };

		try {
			record = await client.getPublicRecord<{ cid?: string; value: Record<string, unknown> }>(
				owner,
				key.collection,
				key.rkey,
			);
		} catch (error) {
			if (!isAbsent(error)) throw error;

			absentUntil.set(uri, now + ABSENT_TTL_MS);

			continue;
		}

		absentUntil.delete(uri);

		await applyEmojiChange(
			ctx,
			{ owner, ...key, cid: record.cid ?? null, value: record.value },
			registry,
		);

		fetched.push(key);
	}

	return loadEmojis(ctx, owner, fetched, registry);
};
