import { COLLECTIONS, SELF } from "@colibri-social/lexicons";
import { and, eq, sql } from "drizzle-orm";
import type { BlobRef, SpaceRecordWrite } from "../writes.js";
import type { BridgesCore } from "./core.js";
import { IMPORT_BATCH_SIZE, isMissing, refusedBatch } from "./records.js";
import {
	type AvatarReplaced,
	type AvatarReplacement,
	BridgeError,
	type RegistrationKey,
} from "./types.js";

export class BridgeAvatars {
	constructor(private readonly core: BridgesCore) {}

	async replaceAvatar(bridge: string, input: AvatarReplacement): Promise<AvatarReplaced> {
		const registration = await this.core.held(bridge, input);
		const { db, tables } = this.core.deps;

		const attributedHere = (bridged: unknown): boolean => {
			const held = bridged as { registration?: unknown; remoteId?: unknown } | null | undefined;

			return held?.registration === registration.id && held.remoteId === input.remoteId;
		};

		const replaced = (bridged: unknown): Record<string, unknown> | null => {
			if (!attributedHere(bridged)) return null;

			const { avatar, ...rest } = bridged as Record<string, unknown>;

			if (JSON.stringify(avatar ?? null) === JSON.stringify(input.avatar ?? null)) return null;

			return input.avatar ? { ...rest, avatar: input.avatar } : rest;
		};

		const rewrite = (space: string, collection: string, rkeys: string[]) => {
			return this.core.queues.run(input.community, async () => {
				const writes: SpaceRecordWrite[] = [];

				for (const rkey of rkeys) {
					const current = await this.core.deps.writer.currentRecord(
						input.community,
						space,
						collection,
						rkey,
					);

					const bridged = current ? replaced(current.bridged) : null;

					if (current && bridged) {
						writes.push({ collection, rkey, record: { ...current, bridged } });
					}
				}

				try {
					return await this.replaceBatch(input.community, space, writes);
				} catch (error) {
					if (input.avatar && isMissing(error, input.avatar)) {
						throw new BridgeError(
							"blobNotFound",
							"the new avatar isn't on the Space's host, upload it again",
						);
					}

					throw error;
				}
			});
		};

		const messageRows = await db
			.select({ space: tables.messages.space, rkey: tables.messages.rkey })
			.from(tables.messages)
			.where(
				and(
					eq(tables.messages.community, input.community),
					eq(tables.messages.author, input.community),
					eq(sql`${tables.messages.bridged} ->> 'registration'`, registration.id),
					eq(sql`${tables.messages.bridged} ->> 'remoteId'`, input.remoteId),
				),
			);

		const rkeysBySpace = new Map<string, string[]>();

		for (const row of messageRows) {
			rkeysBySpace.set(row.space, [...(rkeysBySpace.get(row.space) ?? []), row.rkey]);
		}

		const messages: { space: string; rkey: string }[] = [];

		for (const [space, rkeys] of rkeysBySpace) {
			for (let start = 0; start < rkeys.length; start += IMPORT_BATCH_SIZE) {
				const batch = rkeys.slice(start, start + IMPORT_BATCH_SIZE);
				const written = await rewrite(space, COLLECTIONS.message, batch);

				for (const rkey of written) messages.push({ space, rkey });
			}
		}

		const threadRows = await db
			.select({ space: tables.threads.space })
			.from(tables.threads)
			.where(
				and(
					eq(tables.threads.community, input.community),
					eq(tables.threads.createdBy, input.community),
				),
			);

		const threadRecords = await this.core.deps.writer.currentRecordsIn(
			input.community,
			threadRows.map((row) => row.space),
			COLLECTIONS.thread,
			SELF,
		);

		const threads: string[] = [];

		for (const [space, record] of threadRecords) {
			if (!attributedHere(record.bridged)) continue;

			const written = await rewrite(space, COLLECTIONS.thread, [SELF]);

			if (written.length > 0) threads.push(space);
		}

		return { messages, threads };
	}

	async uploadBlob(
		bridge: string,
		key: RegistrationKey,
		bytes: Uint8Array,
		mimeType: string,
	): Promise<BlobRef> {
		await this.core.writable(bridge, key);

		const wait = this.core.blobBuckets.take(`blob ${key.community}`, this.core.now().getTime());

		if (wait > 0) {
			throw new BridgeError("rateLimited", "the bridge is uploading files too quickly", wait);
		}

		return this.core.deps.writer.uploadBlob(key.community, bytes, mimeType);
	}

	private async replaceBatch(
		community: string,
		space: string,
		writes: SpaceRecordWrite[],
	): Promise<string[]> {
		if (writes.length === 0) return [];

		try {
			const written = await this.core.deps.writer.putMany(community, space, writes);

			return written.map((write) => write.rkey);
		} catch (error) {
			if (!refusedBatch(error)) throw error;
		}

		for (const write of writes) await this.core.deps.writer.put(community, { space, ...write });

		return writes.map((write) => write.rkey);
	}
}
