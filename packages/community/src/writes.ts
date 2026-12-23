import type { Queryable, Schema } from "@colibri-social/appview-db";
import { communitySpaces } from "@colibri-social/lexicons";
import { applyChange, type ProjectionDeps } from "@colibri-social/projections";
import { nextTid, type PdsClient, XrpcError } from "@colibri-social/space";
import { and, eq, inArray } from "drizzle-orm";
import type { CommunityCredentials } from "./credentials.js";

export type WriteDeps = {
	credentials: CommunityCredentials;
	now?: () => number;
	mirror?: {
		db: Queryable;
		tables: Schema;
		projections: ProjectionDeps;
	};
};

export type BlobRef = {
	$type: "blob";
	ref: { $link: string };
	mimeType: string;
	size: number;
};

export type RecordWrite = {
	space: string;
	collection: string;
	rkey?: string;
	record: Record<string, unknown>;
};

export type SpaceRecordWrite = {
	collection: string;
	rkey: string;
	record: Record<string, unknown>;
};

const DEFAULT_PAUSE_SECONDS = 30;
const MAX_PAUSE_SECONDS = 3600;

type Connection = Awaited<ReturnType<CommunityCredentials["connect"]>>;

export class CommunityWriter {
	private readonly pausedUntil = new Map<string, number>();
	private readonly recordTurns = new Map<string, Promise<unknown>>();

	constructor(private readonly deps: WriteDeps) {}

	async withRecord<T>(
		community: string,
		record: { space: string; collection: string; rkey: string },
		work: () => Promise<T>,
	): Promise<T> {
		const key = `${community} ${record.space} ${record.collection} ${record.rkey}`;
		const previous = this.recordTurns.get(key) ?? Promise.resolve();
		const turn = previous.catch(() => undefined).then(work);
		const settled = turn.catch(() => undefined);

		this.recordTurns.set(key, settled);

		try {
			return await turn;
		} finally {
			if (this.recordTurns.get(key) === settled) this.recordTurns.delete(key);
		}
	}

	private now(): number {
		return this.deps.now?.() ?? Date.now();
	}

	private async upstream<T>(
		community: string,
		method: string,
		work: (connection: Connection) => Promise<T>,
	): Promise<T> {
		const until = this.pausedUntil.get(community);

		if (until !== undefined) {
			const remaining = (until - this.now()) / 1000;

			if (remaining > 0) {
				throw new XrpcError(
					429,
					"RateLimitExceeded",
					"the community's host asked to slow down",
					method,
					Math.ceil(remaining),
				);
			}

			this.pausedUntil.delete(community);
		}

		try {
			return await work(await this.deps.credentials.connect(community));
		} catch (error) {
			if (error instanceof XrpcError && error.isRateLimited) {
				const seconds = Math.min(
					error.retryAfterSeconds ?? DEFAULT_PAUSE_SECONDS,
					MAX_PAUSE_SECONDS,
				);

				this.pausedUntil.set(community, this.now() + seconds * 1000);
			}

			throw error;
		}
	}

	spaces(community: string) {
		return communitySpaces(community);
	}

	async uploadBlob(community: string, bytes: Uint8Array, mimeType: string): Promise<BlobRef> {
		return this.upstream(community, "uploadBlob", async ({ pds, session }) => {
			const { blob } = await pds.uploadBlob(session, bytes, mimeType);

			return blob as BlobRef;
		});
	}

	async currentRecord(
		community: string,
		space: string,
		collection: string,
		rkey: string,
	): Promise<Record<string, unknown> | null> {
		const mirror = this.deps.mirror;

		if (!mirror) return null;

		const [row] = await mirror.db
			.select({ value: mirror.tables.records.value })
			.from(mirror.tables.records)
			.where(
				and(
					eq(mirror.tables.records.space, space),
					eq(mirror.tables.records.author, community),
					eq(mirror.tables.records.collection, collection),
					eq(mirror.tables.records.rkey, rkey),
				),
			)
			.limit(1);

		return row?.value ?? null;
	}

	async currentRecordsIn(
		community: string,
		spaces: string[],
		collection: string,
		rkey: string,
	): Promise<Map<string, Record<string, unknown>>> {
		const mirror = this.deps.mirror;

		if (!mirror || spaces.length === 0) return new Map();

		const rows = await mirror.db
			.select({
				space: mirror.tables.records.space,
				value: mirror.tables.records.value,
			})
			.from(mirror.tables.records)
			.where(
				and(
					inArray(mirror.tables.records.space, spaces),
					eq(mirror.tables.records.author, community),
					eq(mirror.tables.records.collection, collection),
					eq(mirror.tables.records.rkey, rkey),
				),
			);

		return new Map(rows.map((row) => [row.space, row.value]));
	}

	async put(
		community: string,
		write: RecordWrite,
		options: { mirror?: boolean } = {},
	): Promise<{ uri: string; rkey: string }> {
		const rkey = write.rkey ?? nextTid();

		const result = await this.upstream(community, "putRecord", ({ pds, session }) => {
			return pds.putRecord(session, { ...write, rkey });
		});

		if (options.mirror !== false) {
			await this.mirrorPut(community, { ...write, rkey }, result.cid);
		}

		return { uri: result.uri, rkey };
	}

	async putMany(
		community: string,
		space: string,
		writes: SpaceRecordWrite[],
	): Promise<{ uri: string; rkey: string }[]> {
		if (writes.length === 0) return [];

		const existing = await this.existingRkeys(community, space, writes);

		const operations = writes.map((write) => ({
			$type: existing.has(`${write.collection} ${write.rkey}`)
				? ("com.atproto.space.applyWrites#update" as const)
				: ("com.atproto.space.applyWrites#create" as const),
			collection: write.collection,
			rkey: write.rkey,
			value: write.record,
		}));

		const results = await this.upstream(community, "applyWrites", ({ pds, session }) => {
			return pds.applyWrites(session, { space, writes: operations });
		});

		const written: { uri: string; rkey: string }[] = [];

		for (const [index, write] of writes.entries()) {
			const result = results[index];

			if (!result?.uri || !result.cid) {
				throw new XrpcError(
					502,
					"UpstreamFailure",
					"the community's host left a write out of its answer",
					"applyWrites",
				);
			}

			await this.mirrorPut(community, { ...write, space }, result.cid);
			written.push({ uri: result.uri, rkey: write.rkey });
		}

		return written;
	}

	async remove(
		community: string,
		params: { space: string; collection: string; rkey: string },
	): Promise<void> {
		await this.upstream(community, "deleteRecord", ({ pds, session }) => {
			return pds.deleteRecord(session, params);
		});

		await this.mirrorRemove(community, params);
	}

	async putPublic(
		community: string,
		write: { collection: string; rkey: string; record: Record<string, unknown> },
	): Promise<{ uri: string; cid: string }> {
		return this.upstream(community, "putRepoRecord", ({ pds, session }) => {
			return pds.putRepoRecord(session, write);
		});
	}

	async removePublic(
		community: string,
		params: { collection: string; rkey: string },
	): Promise<void> {
		await this.upstream(community, "deleteRepoRecord", ({ pds, session }) => {
			return pds.deleteRepoRecord(session, params);
		});
	}

	async createSpaceFor(
		community: string,
		params: Parameters<PdsClient["createSpace"]>[1],
	): Promise<{ space: string }> {
		return this.upstream(community, "createSpace", ({ pds, session }) => {
			return pds.createSpace(session, params);
		});
	}

	async deleteSpaceFor(community: string, space: string): Promise<void> {
		await this.upstream(community, "deleteSpace", ({ pds, session }) => {
			return pds.deleteSpace(session, space);
		});
	}

	private async existingRkeys(
		community: string,
		space: string,
		writes: SpaceRecordWrite[],
	): Promise<Set<string>> {
		const mirror = this.deps.mirror;

		if (!mirror) return new Set();

		const rows = await mirror.db
			.select({
				collection: mirror.tables.records.collection,
				rkey: mirror.tables.records.rkey,
			})
			.from(mirror.tables.records)
			.where(
				and(
					eq(mirror.tables.records.space, space),
					eq(mirror.tables.records.author, community),
					inArray(
						mirror.tables.records.rkey,
						writes.map((write) => write.rkey),
					),
				),
			);

		return new Set(rows.map((row) => `${row.collection} ${row.rkey}`));
	}

	private async mirrorPut(
		community: string,
		write: RecordWrite & { rkey: string },
		cid: string,
	): Promise<void> {
		const mirror = this.deps.mirror;

		if (!mirror) return;

		const row = {
			space: write.space,
			author: community,
			collection: write.collection,
			rkey: write.rkey,
			cid,
			value: write.record,
			indexedAt: new Date().toISOString(),
		};

		await mirror.db
			.insert(mirror.tables.records)
			.values(row)
			.onConflictDoUpdate({
				target: [
					mirror.tables.records.space,
					mirror.tables.records.author,
					mirror.tables.records.collection,
					mirror.tables.records.rkey,
				],
				set: row,
			});

		await applyChange(mirror.projections, {
			space: write.space,
			author: community,
			puts: [{ collection: write.collection, rkey: write.rkey, cid, value: write.record }],
			deletes: [],
		});
	}

	private async mirrorRemove(
		community: string,
		params: { space: string; collection: string; rkey: string },
	): Promise<void> {
		const mirror = this.deps.mirror;

		if (!mirror) return;

		await mirror.db
			.delete(mirror.tables.records)
			.where(
				and(
					eq(mirror.tables.records.space, params.space),
					eq(mirror.tables.records.author, community),
					eq(mirror.tables.records.collection, params.collection),
					eq(mirror.tables.records.rkey, params.rkey),
				),
			);

		await applyChange(mirror.projections, {
			space: params.space,
			author: community,
			puts: [],
			deletes: [{ collection: params.collection, rkey: params.rkey }],
		});
	}
}
