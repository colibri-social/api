import { type EmojiRegistry, emojiRegistry } from "@colibri-social/emoji";
import type { AppContext } from "../../context.js";
import {
	type EmojiClientFor,
	ensureEmojiTracked,
	fetchMissingEmojis,
	isEmojiBackfillStale,
	pdsClientFor,
	refreshEmoji,
} from "../../emoji/backfill.js";
import {
	type CatalogView,
	emojiUri,
	loadCatalog,
	loadEmojis,
	parseEmojiUri,
} from "../../emoji/catalog.js";
import { fireAndForget } from "../../fire-and-forget.js";
import { type EmojiBatch, type EmojiView, type Owner, tracked } from "./shared.js";

export const handleGetCatalog = async (
	ctx: AppContext,
	owner: string,
	registry: EmojiRegistry = emojiRegistry,
): Promise<{ catalog: CatalogView }> => {
	await tracked(ctx, owner, registry);

	if (await isEmojiBackfillStale(ctx, owner)) {
		fireAndForget(ctx.log, "emoji.refreshFailed", () => refreshEmoji(ctx, owner, registry), {
			owner,
		});
	}

	return { catalog: await loadCatalog(ctx, owner, registry) };
};

const BACKFILL_CONCURRENCY = 8;

type EmojiKey = { collection: string; rkey: string };

const keysByOwner = (uris: Iterable<string>, registry: EmojiRegistry) => {
	const byOwner = new Map<string, EmojiKey[]>();

	for (const uri of uris) {
		const parsed = parseEmojiUri(uri);

		if (!parsed?.owner.startsWith("did:")) continue;
		if (registry.forCollection(parsed.collection)?.kind !== "item") continue;

		const keys = byOwner.get(parsed.owner) ?? [];

		keys.push({ collection: parsed.collection, rkey: parsed.rkey });
		byOwner.set(parsed.owner, keys);
	}

	return byOwner;
};

export const handleGetEmojis = async (
	ctx: AppContext,
	uris: readonly string[],
	registry: EmojiRegistry = emojiRegistry,
	clientFor: EmojiClientFor = (owner) => pdsClientFor(ctx, owner),
): Promise<EmojiBatch> => {
	const requested = [...new Set(uris)];
	const owners = [...keysByOwner(requested, registry)];
	const found = new Map<string, EmojiView>();
	const unreachable: Owner[] = [];
	let next = 0;

	const work = async () => {
		while (next < owners.length) {
			const entry = owners[next++];

			if (!entry) return;

			const [owner, keys] = entry;

			try {
				await ensureEmojiTracked(ctx, owner, registry);
			} catch (error) {
				unreachable.push(owner as Owner);
				ctx.log.warn({ code: "UpstreamFailure", owner, error }, "emoji.ownerUnreachable");

				continue;
			}

			for (const emoji of await loadEmojis(ctx, owner, keys, registry)) {
				found.set(emoji.uri, emoji);
			}

			const missing = keys.filter((key) => !found.has(emojiUri(owner, key.collection, key.rkey)));

			if (missing.length === 0) continue;

			try {
				for (const emoji of await fetchMissingEmojis(ctx, owner, missing, clientFor, registry)) {
					found.set(emoji.uri, emoji);
				}
			} catch (error) {
				unreachable.push(owner as Owner);
				ctx.log.warn({ code: "UpstreamFailure", owner, error }, "emoji.recordUnreachable");
			}
		}
	};

	await Promise.all(Array.from({ length: Math.min(BACKFILL_CONCURRENCY, owners.length) }, work));

	const emojis = requested.flatMap((uri) => {
		const emoji = found.get(uri);

		return emoji ? [emoji] : [];
	});

	return unreachable.length > 0 ? { emojis, unreachable: unreachable.sort() } : { emojis };
};
