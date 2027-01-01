import {
	emptySetHash,
	type KemKeyResolver,
	type ProvenCommit,
	type RepoStar,
	RepoUnverifiedError,
	type SpaceClient,
	setHashToBase64,
} from "@colibri-social/space";
import { PutsByRecord } from "./puts-by-record.js";
import { isRepoGone, isRepoMissing, needsRecovery } from "./sync-errors.js";
import type {
	CommittedCursor,
	RecordDelete,
	RecordWrite,
	RepoChange,
	RepoCursor,
	RepoHostResolver,
	StoredRecord,
	SyncLog,
	SyncStore,
} from "./types.js";
import type { HashOp } from "./verify-jobs.js";
import { inlineVerifier, type Verifier } from "./verify-pool.js";

export type RepoSyncOutcome =
	| { kind: "unchanged"; appliedRev: string | null }
	| { kind: "advanced"; change: RepoChange; appliedRev: string | null }
	| { kind: "recovered"; change: RepoChange; appliedRev: string | null }
	| { kind: "gone" };

export type RepoSyncDeps = {
	client: SpaceClient;
	store: SyncStore;
	hosts: RepoHostResolver;
	keys: KemKeyResolver;
	pageLimit?: number;
	verifier?: Verifier;
	maxRepoBytes?: number;
	log?: SyncLog;
};

export const DEFAULT_MAX_REPO_BYTES = 64 * 1024 * 1024;

export class RepoTooLargeError extends Error {
	constructor(
		readonly limitBytes: number,
		readonly space: string,
		readonly author: string,
	) {
		super(`repo archive for ${author} in ${space} exceeds ${limitBytes} bytes`);
		this.name = "RepoTooLargeError";
	}
}

export class RepoHostMissingError extends Error {
	constructor(
		readonly author: string,
		options?: { cause?: unknown },
	) {
		super(`${author} publishes no repo host`, options);
		this.name = "RepoHostMissingError";
	}
}

const collectStar = async (
	star: AsyncIterable<Uint8Array>,
	limitBytes: number,
	space: string,
	author: string,
): Promise<Uint8Array> => {
	const chunks: Uint8Array[] = [];
	let total = 0;

	for await (const chunk of star) {
		total += chunk.byteLength;

		if (total > limitBytes) throw new RepoTooLargeError(limitBytes, space, author);

		chunks.push(chunk);
	}

	const bytes = new Uint8Array(total);
	let offset = 0;

	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}

	return bytes;
};

export type FetchedRepo = {
	rev: string | null;
	setHashBase64: string;
	records: RecordWrite[];
};

export type FetchRepoDeps = Pick<RepoSyncDeps, "client" | "hosts" | "keys" | "maxRepoBytes"> & {
	verifier?: Verifier;
};

const fetchOnce = async (
	deps: FetchRepoDeps,
	verifier: Verifier,
	space: string,
	author: string,
): Promise<FetchedRepo> => {
	const host = await deps.hosts.hostFor(author);
	let repo: RepoStar;

	try {
		repo = await deps.client.getRepoStar(space, host, author);
	} catch (error) {
		if (!isRepoMissing(error)) throw error;

		return { rev: null, setHashBase64: setHashToBase64(emptySetHash()), records: [] };
	}

	const verified = await verifier.repo({
		space,
		author,
		keyShare: repo.keyShare,
		sharedSecret: repo.sharedSecret,
		headers: repo.headers,
		star: await collectStar(repo.star, deps.maxRepoBytes ?? DEFAULT_MAX_REPO_BYTES, space, author),
	});

	if (!verified.authentic) throw new RepoUnverifiedError(space, author);

	return {
		rev: verified.commit.rev,
		setHashBase64: verified.setHashBase64,
		records: verified.records,
	};
};

export const fetchVerifiedRepo = async (
	deps: FetchRepoDeps,
	space: string,
	author: string,
): Promise<FetchedRepo> => {
	const verifier = deps.verifier ?? inlineVerifier();

	try {
		return await fetchOnce(deps, verifier, space, author);
	} catch (error) {
		if (!(error instanceof RepoUnverifiedError)) throw error;

		await deps.keys.kemKeyFor(author, true);

		return fetchOnce(deps, verifier, space, author);
	}
};

export class RepoSync {
	private readonly verifier: Verifier;

	constructor(private readonly deps: RepoSyncDeps) {
		this.verifier = deps.verifier ?? inlineVerifier();
	}

	async sync(space: string, author: string): Promise<RepoSyncOutcome> {
		try {
			return await this.attempt(space, author);
		} catch (error) {
			if (!(error instanceof RepoUnverifiedError)) throw error;

			await this.deps.keys.kemKeyFor(author, true);

			return this.attempt(space, author);
		}
	}

	private async attempt(space: string, author: string): Promise<RepoSyncOutcome> {
		try {
			return await this.syncFromCurrentHost(space, author);
		} catch (error) {
			if (error instanceof RepoHostMissingError) return this.park(space, author);

			throw error;
		}
	}

	private async syncFromCurrentHost(space: string, author: string): Promise<RepoSyncOutcome> {
		const cursor = (await this.deps.store.loadCursor(space, author)) ?? blankCursor(space, author);
		const host = await this.deps.hosts.hostFor(author);

		try {
			return await this.syncFrom(space, author, host, cursor);
		} catch (error) {
			if (!isRepoGone(error) && !isRepoMissing(error)) throw error;

			const current = await this.recheckedHost(author, host, error, cursor);

			if (current === host) return this.settleUnavailable(space, author, host, cursor, error);

			this.deps.log?.("repo.hostMoved", { space, author, from: host, to: current });

			return this.syncFrom(space, author, current, cursor).catch((cause: unknown) =>
				this.settleUnavailable(space, author, current, cursor, cause),
			);
		}
	}

	private async recheckedHost(
		author: string,
		host: string,
		error: unknown,
		cursor: RepoCursor,
	): Promise<string> {
		if (!this.deps.hosts.refresh) return host;
		if (isRepoMissing(error) && cursor.appliedRev === null) return host;

		return this.deps.hosts.refresh(author);
	}

	private async settleUnavailable(
		space: string,
		author: string,
		host: string,
		cursor: RepoCursor,
		error: unknown,
	): Promise<RepoSyncOutcome> {
		if (isRepoMissing(error)) return this.empty(space, author);
		if (!isRepoGone(error)) throw error;

		await this.deps.store.dropRepo(space, author);

		if (cursor.appliedRev !== null) {
			this.deps.log?.("repo.gone", { space, author, host, code: error.code });
		}

		return { kind: "gone" };
	}

	private async syncFrom(
		space: string,
		author: string,
		host: string,
		cursor: RepoCursor,
	): Promise<RepoSyncOutcome> {
		if (cursor.appliedRev === null && cursor.setHashBase64 === null) {
			return this.recover(space, author, host);
		}

		try {
			return await this.advance(space, author, host, cursor);
		} catch (error) {
			if (needsRecovery(error)) return this.recover(space, author, host);

			throw error;
		}
	}

	private async park(space: string, author: string): Promise<RepoSyncOutcome> {
		await this.deps.store.dropRepo(space, author);
		await this.deps.store.saveCursor({ ...blankCursor(space, author), state: "gone" });

		return { kind: "gone" };
	}

	private async advance(
		space: string,
		author: string,
		host: string,
		cursor: RepoCursor,
	): Promise<RepoSyncOutcome> {
		const puts = new PutsByRecord();
		const deletes: RecordDelete[] = [];
		const ops: HashOp[] = [];
		let rev = cursor.appliedRev;
		let commit: ProvenCommit | undefined;
		let pageCursor: string | undefined;

		do {
			const page = await this.deps.client.listRepoOps(space, host, author, {
				...(rev ? { since: rev } : {}),
				...(pageCursor ? { cursor: pageCursor } : {}),
				limit: this.deps.pageLimit ?? 100,
			});

			for (const op of page.ops) {
				ops.push({ collection: op.collection, rkey: op.rkey, cid: op.cid, prev: op.prev });

				if (op.cid === null) {
					puts.undo(op);
					deletes.push({ collection: op.collection, rkey: op.rkey });
				} else if (op.value) {
					puts.add({
						collection: op.collection,
						rkey: op.rkey,
						cid: op.cid,
						value: op.value,
						...(op.prev === null ? { rev: op.rev } : {}),
					});
				}

				rev = op.rev;
			}

			commit = page.commit;
			pageCursor = page.cursor ?? undefined;
		} while (pageCursor);

		if (!commit) throw new RepoUnverifiedError(space, author);

		if (ops.length === 0 && commit.commit.rev === cursor.appliedRev) {
			return { kind: "unchanged", appliedRev: cursor.appliedRev };
		}

		const verified = await this.verifier.advance({
			space,
			author,
			setHashBase64: cursor.setHashBase64,
			ops,
			commit,
		});

		if (!verified.authentic) throw new RepoUnverifiedError(space, author);
		if (!verified.matches) return this.recover(space, author, host);

		rev = commit.commit.rev;

		const change: RepoChange = { space, author, puts: puts.list(), deletes };

		await this.deps.store.commit(change, {
			space,
			author,
			appliedRev: rev,
			setHashBase64: verified.setHashBase64,
			state: "active",
		});

		return { kind: "advanced", change, appliedRev: rev };
	}

	private async empty(space: string, author: string): Promise<RepoSyncOutcome> {
		const held = await this.deps.store.replace(
			{ space, author, puts: [] },
			{
				space,
				author,
				appliedRev: null,
				setHashBase64: setHashToBase64(emptySetHash()),
				state: "active",
			},
		);

		const deletes = held.map(({ collection, rkey }) => ({ collection, rkey }));

		if (deletes.length === 0) return { kind: "unchanged", appliedRev: null };

		return {
			kind: "recovered",
			change: { space, author, puts: [], deletes },
			appliedRev: null,
		};
	}

	private async recover(space: string, author: string, host: string): Promise<RepoSyncOutcome> {
		const repo = await this.deps.client.getRepoStar(space, host, author);

		const verified = await this.verifier.repo({
			space,
			author,
			keyShare: repo.keyShare,
			sharedSecret: repo.sharedSecret,
			headers: repo.headers,
			star: await collectStar(
				repo.star,
				this.deps.maxRepoBytes ?? DEFAULT_MAX_REPO_BYTES,
				space,
				author,
			),
		});

		if (!verified.authentic) throw new RepoUnverifiedError(space, author);

		const cursor: CommittedCursor = {
			space,
			author,
			appliedRev: verified.commit.rev,
			setHashBase64: verified.setHashBase64,
			state: "active",
		};

		const held = await this.deps.store.replace({ space, author, puts: verified.records }, cursor);
		const unchanged = new Set(held.map(storedKey));

		const puts = verified.records.map((put) =>
			unchanged.has(storedKey(put)) ? { ...put, replayed: true } : { ...put, recovered: true },
		);

		const kept = new Set(verified.records.map(recordKey));

		const deletes = held
			.filter((record) => !kept.has(recordKey(record)))
			.map(({ collection, rkey }) => ({ collection, rkey }));

		return {
			kind: "recovered",
			change: { space, author, puts, deletes },
			appliedRev: verified.commit.rev,
		};
	}
}

const recordKey = ({ collection, rkey }: RecordDelete): string => {
	return `${collection}/${rkey}`;
};

const storedKey = (record: StoredRecord): string => {
	return `${record.collection}/${record.rkey}/${record.cid}`;
};

const blankCursor = (space: string, author: string): RepoCursor => {
	return {
		space,
		author,
		appliedRev: null,
		setHashBase64: null,
		state: "pending",
		consecutiveFailures: 0,
		retryAfter: null,
	};
};
