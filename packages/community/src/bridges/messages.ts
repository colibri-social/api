import { COLLECTIONS } from "@colibri-social/lexicons";
import { type SpaceRecordPointer, tidAt, tidPlus } from "@colibri-social/space";
import { and, eq } from "drizzle-orm";
import type { BlobRef, RecordWrite, SpaceRecordWrite } from "../writes.js";
import type { BridgesCore } from "./core.js";
import {
	IMPORT_BATCH_SIZE,
	isMissing,
	messagePointer,
	messageUri,
	notLinked,
	pointerOf,
	REKEY_OFFSETS_MICROS,
	refusedBatch,
	refusedKey,
	replyFields,
} from "./records.js";
import {
	type BridgedEditInput,
	type BridgedImportInput,
	type BridgedImportResult,
	type BridgedMessageInput,
	type BridgedReactionInput,
	type BridgedRecordKey,
	type BridgedWrite,
	BridgeError,
} from "./types.js";

const KEYED_POST_WINDOW_MS = 23 * 60 * 60 * 1000;

const isRecent = (createdAt: string, now: string): boolean => {
	return Date.parse(now) - Date.parse(createdAt) < KEYED_POST_WINDOW_MS;
};

export class BridgeMessages {
	constructor(private readonly core: BridgesCore) {}

	async postMessage(bridge: string, input: BridgedMessageInput): Promise<BridgedWrite> {
		const registration = await this.core.linked(bridge, input, input.channel);
		const now = this.core.now().toISOString();
		const createdAt = input.createdAt && input.createdAt < now ? input.createdAt : now;

		const record: Record<string, unknown> = {
			$type: COLLECTIONS.message,
			text: input.text,
			createdAt,
			bridged: this.core.attribution(registration, input.author, input.remoteMessage),
		};

		if (input.facets?.length) record.facets = input.facets;

		Object.assign(record, replyFields(input.channel, input.parentUri, input.parent));

		if (input.attachments?.length) record.attachments = input.attachments;
		if (input.forward) record.forward = input.forward;

		const write = { space: input.channel, collection: COLLECTIONS.message, record };

		const rkey =
			input.remoteMessage && input.createdAt === createdAt && isRecent(createdAt, now)
				? tidAt(createdAt, `${registration.id} ${input.remoteMessage}`)
				: null;

		return this.core.queues.run(input.community, () => {
			return rkey
				? this.putKeyed(input.community, { ...write, rkey })
				: this.putBridged(input.community, write);
		});
	}

	async importMessages(bridge: string, input: BridgedImportInput): Promise<BridgedImportResult[]> {
		const registration = await this.core.held(bridge, input, "import");

		if (!registration.enabled) {
			throw new BridgeError("disabled", "an admin has paused this registration");
		}

		const channel = await this.core.linkedChannelOf(registration, input.channel);

		if (!channel) throw notLinked();

		const request = registration.links.find((link) => link.channel === channel)?.backfill;

		if (!request) {
			throw new BridgeError(
				"backfillNotRequested",
				"no admin has asked for a history import on this channel",
			);
		}

		const since = request.since ? Date.parse(request.since) : Number.NEGATIVE_INFINITY;
		const until = Date.parse(request.requestedAt);

		for (const message of input.messages) {
			const sent = Date.parse(message.createdAt);

			if (Number.isNaN(sent) || sent < since || sent > until) {
				throw new BridgeError(
					"outsideBackfillRange",
					`message ${message.remoteMessage} was sent outside the requested range`,
				);
			}
		}

		const keyed = (await this.core.deps.hasRateLimitKey?.(input.community)) ?? false;
		const importBuckets = keyed ? this.core.keyedImportBuckets : this.core.importBuckets;

		const wait = importBuckets.take(
			`import ${input.community}`,
			this.core.now().getTime(),
			input.messages.length,
		);

		if (wait > 0) {
			throw new BridgeError("rateLimited", "the bridge is importing messages too quickly", wait);
		}

		const writes = input.messages.map((message) => {
			const record: Record<string, unknown> = {
				$type: COLLECTIONS.message,
				text: message.text,
				createdAt: message.createdAt,
				bridged: {
					...this.core.attribution(registration, message.author, message.remoteMessage),
					imported: true,
				},
			};

			if (message.facets?.length) record.facets = message.facets;

			Object.assign(record, replyFields(input.channel, message.parentUri, message.parent));

			if (message.attachments?.length) record.attachments = message.attachments;
			if (message.forward) record.forward = message.forward;

			return {
				remoteMessage: message.remoteMessage,
				collection: COLLECTIONS.message,
				rkey: tidAt(message.createdAt, `${registration.id} ${message.remoteMessage}`),
				record,
			};
		});

		return this.core.queues.run(input.community, async () => {
			const results: BridgedImportResult[] = [];

			for (let start = 0; start < writes.length; start += IMPORT_BATCH_SIZE) {
				const batch = writes.slice(start, start + IMPORT_BATCH_SIZE);
				const written = await this.importBatch(input.community, input.channel, batch);

				for (const [index, write] of batch.entries()) {
					results.push({
						remoteMessage: write.remoteMessage,
						rkey: write.rkey,
						...written[index],
					});
				}
			}

			return results;
		});
	}

	async editMessage(bridge: string, input: BridgedEditInput): Promise<void> {
		await this.core.linked(bridge, input, input.channel);

		await this.core.queues.run(input.community, async () => {
			const current = await this.core.ownRecord(input, COLLECTIONS.message);

			const record: Record<string, unknown> = {
				...current,
				$type: COLLECTIONS.message,
				text: input.text,
				updatedAt: this.core.now().toISOString(),
			};

			if (input.facets?.length) record.facets = input.facets;
			else delete record.facets;

			await this.core.deps.writer.put(input.community, {
				space: input.channel,
				collection: COLLECTIONS.message,
				rkey: input.rkey,
				record,
			});
		});
	}

	async deleteMessage(bridge: string, input: BridgedRecordKey): Promise<void> {
		await this.core.linked(bridge, input, input.channel);

		await this.core.queues.run(input.community, async () => {
			await this.core.ownRecord(input, COLLECTIONS.message);

			await this.core.deps.writer.remove(input.community, {
				space: input.channel,
				collection: COLLECTIONS.message,
				rkey: input.rkey,
			});
		});
	}

	async addReaction(
		bridge: string,
		input: BridgedReactionInput,
	): Promise<{ rkey: string; target: SpaceRecordPointer; uri?: string }> {
		const registration = await this.core.linked(bridge, input, input.channel);
		const bridged = this.core.attribution(registration, input.author);
		const target = messagePointer(input.channel, input.uri, input.target) ?? input.target;
		const uri = messageUri(input.channel, target);

		return this.core.queues.run(input.community, async () => {
			const { db, tables } = this.core.deps;

			const [existing] = await db
				.select({ rkey: tables.reactions.rkey })
				.from(tables.reactions)
				.where(
					and(
						eq(tables.reactions.space, input.channel),
						eq(tables.reactions.targetAuthor, target.did),
						eq(tables.reactions.targetRkey, target.rkey),
						eq(tables.reactions.author, input.community),
						eq(tables.reactions.bridgedFrom, `${registration.id} ${input.author.id}`),
						eq(tables.reactions.emoji, input.emoji),
					),
				)
				.limit(1);

			if (existing) {
				throw new BridgeError("alreadyReacted", "this person already reacted with that emoji");
			}

			const { rkey } = await this.core.deps.writer.put(input.community, {
				space: input.channel,
				collection: COLLECTIONS.reaction,
				record: {
					$type: COLLECTIONS.reaction,
					emoji: input.emoji,
					target: { did: target.did, rkey: target.rkey },
					...(uri ? { uri } : {}),
					bridged,
				},
			});

			return { rkey, target, ...(uri ? { uri } : {}) };
		});
	}

	async removeReaction(
		bridge: string,
		input: BridgedRecordKey,
	): Promise<{
		target: unknown;
		uri?: string;
		emoji: unknown;
		author: { id: string; name: string };
	}> {
		await this.core.linked(bridge, input, input.channel);

		return this.core.queues.run(input.community, async () => {
			const current = await this.core.ownRecord(input, COLLECTIONS.reaction);

			await this.core.deps.writer.remove(input.community, {
				space: input.channel,
				collection: COLLECTIONS.reaction,
				rkey: input.rkey,
			});

			const bridged = current.bridged as { remoteId?: unknown; name?: unknown };

			const target = messagePointer(
				input.channel,
				typeof current.uri === "string" ? current.uri : undefined,
				pointerOf(current.target),
			);

			const uri = target ? messageUri(input.channel, target) : null;

			return {
				target: target ?? current.target,
				...(uri ? { uri } : {}),
				emoji: current.emoji,
				author: { id: String(bridged.remoteId ?? ""), name: String(bridged.name ?? "") },
			};
		});
	}

	private async importBatch(
		community: string,
		space: string,
		batch: SpaceRecordWrite[],
	): Promise<BridgedWrite[]> {
		try {
			const written = await this.core.deps.writer.putMany(community, space, batch);

			return written.map((write) => ({ rkey: write.rkey }));
		} catch (error) {
			if (!refusedBatch(error)) throw error;
		}

		const results: BridgedWrite[] = [];

		for (const write of batch) {
			results.push(
				await this.putKeyed(community, {
					space,
					collection: write.collection,
					rkey: write.rkey,
					record: write.record,
				}),
			);
		}

		return results;
	}

	private async putKeyed(
		community: string,
		write: RecordWrite & { rkey: string },
	): Promise<BridgedWrite> {
		let refusal: unknown;

		for (const offset of REKEY_OFFSETS_MICROS) {
			try {
				return await this.putBridged(community, {
					...write,
					rkey: tidPlus(write.rkey, offset),
				});
			} catch (error) {
				if (!refusedKey(error)) throw error;

				refusal = error;
			}
		}

		throw refusal;
	}

	private async putBridged(community: string, write: RecordWrite): Promise<BridgedWrite> {
		try {
			const { rkey } = await this.core.deps.writer.put(community, write);

			return { rkey };
		} catch (error) {
			const bridged = write.record.bridged as { avatar?: BlobRef } | undefined;

			if (!bridged?.avatar || !isMissing(error, bridged.avatar)) throw error;

			const { avatar, ...withoutAvatar } = bridged;

			const { rkey } = await this.core.deps.writer.put(community, {
				...write,
				record: { ...write.record, bridged: withoutAvatar },
			});

			return { rkey, avatarDropped: true };
		}
	}
}
