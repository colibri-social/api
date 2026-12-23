import { randomBytes, timingSafeEqual } from "node:crypto";
import { anyOf, type Database, type Queryable } from "@colibri-social/appview-db";
import { ExpiringMap } from "@colibri-social/community";
import type { LinkEmbed } from "@colibri-social/embeds";
import type { CachedIdentity, IdentityStore } from "@colibri-social/identity";
import { isChannelSpaceType, isThreadSpaceType, toJsonForm } from "@colibri-social/lexicons";
import {
	admittedKeyOf,
	admittedKeys,
	applyChange,
	type ProjectionDeps,
} from "@colibri-social/projections";
import { emptySetHash, setHashToBase64 } from "@colibri-social/space";
import type { RepoChange, RepoCursor, SweptRepo, SyncStore } from "@colibri-social/space-sync";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { STORED_PREVIEW_TTL_MS, type StoredPreviews } from "./link-embeds.js";
import { type SupportProbe, spacesSupport, spacesSupportProbe } from "./polyfill/detect.js";
import { hostedAuthorsIn, isAuthoritativeHere, repoHostMode } from "./polyfill/host-mode.js";
import { checkFallback } from "./polyfill/migration.js";
import type { RevocableCredentialStorage } from "./remembered-credentials.js";

export type NotifyTokens = {
	tokenFor(space: string): Promise<string>;
	matches(space: string, token: string): Promise<boolean>;
	forget(space: string): void;
};

const IDENTITY_WRITE_BATCH = 500;
const EMPTY_SET_HASH = setHashToBase64(emptySetHash());

export const drizzleIdentityStore = ({ db, tables }: Database): IdentityStore => {
	return {
		load: async (dids) => {
			const out = new Map<string, CachedIdentity>();

			if (dids.length === 0) return out;

			const rows = await db
				.select()
				.from(tables.identityCache)
				.where(anyOf(tables.identityCache.did, dids));

			for (const row of rows) {
				out.set(row.did, {
					did: row.did,
					handle: row.handle,
					handleVerified: row.handleVerified,
					pds: row.pds,
					signingKey: row.signingKey,
					fetchedAt: new Date(row.fetchedAt),
				});
			}

			return out;
		},
		save: async (entries) => {
			if (entries.length === 0) return;

			const rows = entries
				.map((entry) => ({
					did: entry.did,
					handle: entry.handle,
					handleVerified: entry.handleVerified,
					pds: entry.pds,
					signingKey: entry.signingKey,
					fetchedAt: entry.fetchedAt.toISOString(),
				}))
				.sort((a, b) => (a.did < b.did ? -1 : 1));

			for (let start = 0; start < rows.length; start += IDENTITY_WRITE_BATCH) {
				await db
					.insert(tables.identityCache)
					.values(rows.slice(start, start + IDENTITY_WRITE_BATCH))
					.onConflictDoUpdate({
						target: tables.identityCache.did,
						set: {
							handle: sql`excluded.handle`,
							handleVerified: sql`excluded.handle_verified`,
							pds: sql`excluded.pds`,
							signingKey: sql`excluded.signing_key`,
							fetchedAt: sql`excluded.fetched_at`,
						},
					});
			}
		},
	};
};

export const drizzleStoredPreviews = (
	{ db, tables }: Database,
	now: () => number = Date.now,
): StoredPreviews => {
	return {
		load: async (keys) => {
			const out = new Map<string, LinkEmbed>();

			if (keys.length === 0) return out;

			const rows = await db
				.select()
				.from(tables.linkPreviews)
				.where(inArray(tables.linkPreviews.url, [...keys]));

			for (const row of rows) {
				if (now() - new Date(row.fetchedAt).getTime() > STORED_PREVIEW_TTL_MS) continue;

				out.set(row.url, row.embed as LinkEmbed);
			}

			return out;
		},
		save: async (key, embed) => {
			const row = {
				url: key,
				embed: embed as unknown as Record<string, unknown>,
				fetchedAt: new Date(now()).toISOString(),
			};

			await db
				.insert(tables.linkPreviews)
				.values(row)
				.onConflictDoUpdate({ target: tables.linkPreviews.url, set: row });
		},
	};
};

export const drizzleCredentialStorage = ({ db, tables }: Database): RevocableCredentialStorage => {
	return {
		load: async (space) => {
			const [row] = await db
				.select()
				.from(tables.spaceCredentials)
				.where(eq(tables.spaceCredentials.space, space))
				.limit(1);

			if (!row) return null;

			return {
				credential: row.credential,
				privateKey: row.privateKey,
				keyDid: row.keyDid,
				expiresAt: new Date(row.expiresAt),
			};
		},
		save: async (space, credential) => {
			const row = {
				space,
				credential: credential.credential,
				keyDid: credential.keyDid,
				privateKey: credential.privateKey,
				expiresAt: credential.expiresAt.toISOString(),
			};

			await db
				.insert(tables.spaceCredentials)
				.values(row)
				.onConflictDoUpdate({ target: tables.spaceCredentials.space, set: row });
		},
		forget: async (space) => {
			await db.delete(tables.spaceCredentials).where(eq(tables.spaceCredentials.space, space));
		},
		forgetRejected: async (space, credential) => {
			await db
				.delete(tables.spaceCredentials)
				.where(
					and(
						eq(tables.spaceCredentials.space, space),
						eq(tables.spaceCredentials.credential, credential),
					),
				);
		},
	};
};

const toCursor = (row: {
	space: string;
	author: string;
	appliedRev: string | null;
	setHashBase64: string | null;
	state: string;
	consecutiveFailures: number;
	retryAfter: string | null;
}): RepoCursor => {
	return {
		space: row.space,
		author: row.author,
		appliedRev: row.appliedRev,
		setHashBase64: row.setHashBase64,
		state: row.state as RepoCursor["state"],
		consecutiveFailures: row.consecutiveFailures,
		retryAfter: row.retryAfter ? new Date(row.retryAfter) : null,
	};
};

export type SyncStoreOptions = {
	threadIdleSeconds: number;
	probe?: SupportProbe;
};

export const drizzleSyncStore = (
	database: Database,
	projections: ProjectionDeps,
	options: SyncStoreOptions,
): SyncStore => {
	const { db, tables } = database;

	const now = () => {
		return new Date().toISOString();
	};

	const support = spacesSupport({ database, probe: options.probe ?? spacesSupportProbe() });

	const withoutHosted = async (space: string, authors: string[]): Promise<string[]> => {
		const hosted = new Set(await hostedAuthorsIn({ db, tables }, space, authors));

		return authors.filter((author) => !hosted.has(author));
	};

	const writeCursor = async (
		tx: Queryable,
		cursor: Pick<RepoCursor, "space" | "author" | "appliedRev" | "setHashBase64" | "state">,
	) => {
		const row = {
			space: cursor.space,
			author: cursor.author,
			appliedRev: cursor.appliedRev,
			setHashBase64: cursor.setHashBase64,
			state: cursor.state,
			error: null,
			consecutiveFailures: 0,
			retryAfter: null,
			syncedAt: now(),
		};

		await tx
			.insert(tables.spaceRepos)
			.values(row)
			.onConflictDoUpdate({
				target: [tables.spaceRepos.space, tables.spaceRepos.author],
				set: row,
			});
	};

	const forgetRefusal = (
		tx: Queryable,
		space: string,
		author: string,
		entry: { collection: string; rkey: string },
	) => {
		return tx
			.delete(tables.refusedWrites)
			.where(
				and(
					eq(tables.refusedWrites.space, space),
					eq(tables.refusedWrites.author, author),
					eq(tables.refusedWrites.collection, entry.collection),
					eq(tables.refusedWrites.rkey, entry.rkey),
				),
			);
	};

	const project = (
		tx: Queryable,
		change: RepoChange,
		admittedBefore?: ProjectionDeps["admittedBefore"],
	) => {
		return applyChange(
			{ ...projections, db: tx, ...(admittedBefore ? { admittedBefore } : {}) },
			{
				space: change.space,
				author: change.author,
				puts: change.puts.map((put) => ({
					collection: put.collection,
					rkey: put.rkey,
					cid: put.cid,
					value: put.value,
					...(put.rev ? { rev: put.rev } : {}),
				})),
				deletes: change.deletes,
			},
		);
	};

	return {
		listSpaces: async () => {
			const rows = await db
				.select({ uri: tables.spaces.uri, authority: tables.spaces.authority })
				.from(tables.spaces);

			return rows;
		},

		isOrphaned: async (space) => {
			const [row] = await db
				.select({ community: tables.spaces.community })
				.from(tables.spaces)
				.where(eq(tables.spaces.uri, space))
				.limit(1);

			if (!row?.community) return false;

			const [owner] = await db
				.select({ did: tables.communities.did })
				.from(tables.communities)
				.where(eq(tables.communities.did, row.community))
				.limit(1);

			return !owner;
		},

		listRegistrations: async () => {
			const rows = await db
				.select()
				.from(tables.notifyRegistrations)
				.where(isNotNull(tables.notifyRegistrations.expiresAt));

			return rows.flatMap((row) =>
				row.expiresAt ? [{ space: row.space, expiresAt: new Date(row.expiresAt) }] : [],
			);
		},

		saveRegistration: async ({ space, expiresAt }) => {
			await db
				.update(tables.notifyRegistrations)
				.set({ expiresAt: expiresAt.toISOString() })
				.where(eq(tables.notifyRegistrations.space, space));
		},

		hostedAuthors: async (space, authors) => hostedAuthorsIn({ db, tables }, space, authors),

		isHosted: async (space, author) => {
			return isAuthoritativeHere(await repoHostMode({ db, tables }, space, author));
		},

		spacesUnsupported: async (_space, author, host) => {
			await checkFallback({ database, support }, author, host);
		},

		listParkedHosts: async () => {
			const rows = await db
				.select({ host: tables.parkedRepoHosts.host })
				.from(tables.parkedRepoHosts);

			return rows.map((row) => row.host);
		},

		parkHost: async (host, reason, lastError) => {
			const row = { host, reason, lastError, parkedAt: now() };

			await db
				.insert(tables.parkedRepoHosts)
				.values(row)
				.onConflictDoUpdate({ target: tables.parkedRepoHosts.host, set: row });
		},

		unparkHost: async (host) => {
			await db.delete(tables.parkedRepoHosts).where(eq(tables.parkedRepoHosts.host, host));
		},

		expectedRepos: async (space) => {
			const [row] = await db
				.select({
					authority: tables.spaces.authority,
					spaceType: tables.spaces.spaceType,
					community: tables.spaces.community,
				})
				.from(tables.spaces)
				.where(eq(tables.spaces.uri, space))
				.limit(1);

			if (!row) return [];

			if (isThreadSpaceType(row.spaceType)) {
				const writers = await db
					.select({ author: tables.spaceRepos.author })
					.from(tables.spaceRepos)
					.where(eq(tables.spaceRepos.space, space));

				return withoutHosted(space, [
					...new Set([row.authority, ...writers.map((writer) => writer.author)]),
				]);
			}

			if (!row.community || !isChannelSpaceType(row.spaceType)) return [row.authority];

			const members = await db
				.select({ did: tables.members.did })
				.from(tables.members)
				.where(eq(tables.members.community, row.community));

			return withoutHosted(space, [row.authority, ...members.map((member) => member.did)]);
		},

		sweepEligible: async (space) => {
			const [row] = await db
				.select({ spaceType: tables.spaces.spaceType })
				.from(tables.spaces)
				.where(eq(tables.spaces.uri, space))
				.limit(1);

			if (!row || !isThreadSpaceType(row.spaceType)) return true;

			const [thread] = await db
				.select({ lastActivityAt: tables.threads.lastActivityAt })
				.from(tables.threads)
				.where(eq(tables.threads.space, space))
				.limit(1);

			if (!thread) return true;

			const idleFor = Date.now() - Date.parse(thread.lastActivityAt);

			return !Number.isFinite(idleFor) || idleFor < options.threadIdleSeconds * 1000;
		},

		listCursors: async (space) => {
			const { author, appliedRev, state, retryAfter, setHashBase64 } = tables.spaceRepos;

			const rows = await db
				.select({
					author,
					appliedRev,
					state,
					retryAfter,
					hasEmptySet: sql`coalesce(${eq(setHashBase64, EMPTY_SET_HASH)}, false)`.mapWith(Boolean),
				})
				.from(tables.spaceRepos)
				.where(eq(tables.spaceRepos.space, space));

			return rows.map((row) => ({
				...row,
				state: row.state as SweptRepo["state"],
				retryAfter: row.retryAfter ? new Date(row.retryAfter) : null,
			}));
		},

		loadCursor: async (space, author) => {
			const [row] = await db
				.select()
				.from(tables.spaceRepos)
				.where(and(eq(tables.spaceRepos.space, space), eq(tables.spaceRepos.author, author)))
				.limit(1);

			return row ? toCursor(row) : null;
		},

		saveCursor: async (cursor) => {
			const row = {
				space: cursor.space,
				author: cursor.author,
				appliedRev: cursor.appliedRev,
				setHashBase64: cursor.setHashBase64,
				state: cursor.state,
				consecutiveFailures: cursor.consecutiveFailures,
				retryAfter: cursor.retryAfter?.toISOString() ?? null,
				syncedAt: now(),
			};

			await db
				.insert(tables.spaceRepos)
				.values(row)
				.onConflictDoUpdate({
					target: [tables.spaceRepos.space, tables.spaceRepos.author],
					set: row,
				});
		},

		commit: async (change, cursor) => {
			await db.transaction(async (tx) => {
				for (const put of change.puts) {
					const row = {
						space: change.space,
						author: change.author,
						collection: put.collection,
						rkey: put.rkey,
						cid: put.cid,
						value: toJsonForm(put.value),
						indexedAt: now(),
					};

					await tx
						.insert(tables.records)
						.values(row)
						.onConflictDoUpdate({
							target: [
								tables.records.space,
								tables.records.author,
								tables.records.collection,
								tables.records.rkey,
							],
							set: row,
						});
				}

				for (const entry of change.deletes) {
					const [removed] = await tx
						.delete(tables.records)
						.where(
							and(
								eq(tables.records.space, change.space),
								eq(tables.records.author, change.author),
								eq(tables.records.collection, entry.collection),
								eq(tables.records.rkey, entry.rkey),
							),
						)
						.returning({ value: tables.records.value });

					if (removed) entry.previous = removed.value as Record<string, unknown>;

					await forgetRefusal(tx, change.space, change.author, entry);
				}

				await project(tx, change);
				await writeCursor(tx, cursor);
			});
		},

		replace: async (change, cursor) => {
			const existing = await db
				.select({
					collection: tables.records.collection,
					rkey: tables.records.rkey,
					cid: tables.records.cid,
				})
				.from(tables.records)
				.where(
					and(eq(tables.records.space, change.space), eq(tables.records.author, change.author)),
				);

			await db.transaction(async (tx) => {
				const admitted = await admittedKeys({ db: tx, tables }, change.space, change.author);
				const kept = new Set(change.puts.map((put) => admittedKeyOf(put.collection, put.rkey)));

				await tx
					.delete(tables.records)
					.where(
						and(eq(tables.records.space, change.space), eq(tables.records.author, change.author)),
					);

				for (const entry of existing) {
					if (kept.has(admittedKeyOf(entry.collection, entry.rkey))) continue;

					await forgetRefusal(tx, change.space, change.author, entry);
				}

				for (const put of change.puts) {
					await tx.insert(tables.records).values({
						space: change.space,
						author: change.author,
						collection: put.collection,
						rkey: put.rkey,
						cid: put.cid,
						value: toJsonForm(put.value),
						indexedAt: now(),
					});
				}

				await project(tx, {
					space: change.space,
					author: change.author,
					puts: [],
					deletes: existing.map(({ collection, rkey }) => ({ collection, rkey })),
				});

				await project(
					tx,
					{
						space: change.space,
						author: change.author,
						puts: change.puts,
						deletes: [],
					},
					(ref) => admitted.has(admittedKeyOf(ref.collection, ref.rkey)),
				);

				await writeCursor(tx, cursor);
			});

			return existing;
		},

		dropRepo: async (space, author) => {
			const existing = await db
				.select({ collection: tables.records.collection, rkey: tables.records.rkey })
				.from(tables.records)
				.where(and(eq(tables.records.space, space), eq(tables.records.author, author)));

			await db.transaction(async (tx) => {
				await tx
					.delete(tables.records)
					.where(and(eq(tables.records.space, space), eq(tables.records.author, author)));

				await project(tx, { space, author, puts: [], deletes: existing });

				await tx
					.delete(tables.refusedWrites)
					.where(
						and(eq(tables.refusedWrites.space, space), eq(tables.refusedWrites.author, author)),
					);

				await tx
					.delete(tables.spaceRepos)
					.where(and(eq(tables.spaceRepos.space, space), eq(tables.spaceRepos.author, author)));
			});
		},

		dropSpace: async (space) => {
			const authors = await db
				.selectDistinct({ author: tables.records.author })
				.from(tables.records)
				.where(eq(tables.records.space, space));

			await db.transaction(async (tx) => {
				const existing = await tx
					.select({
						author: tables.records.author,
						collection: tables.records.collection,
						rkey: tables.records.rkey,
					})
					.from(tables.records)
					.where(eq(tables.records.space, space));

				await tx.delete(tables.records).where(eq(tables.records.space, space));

				for (const { author } of authors) {
					const deletes = existing
						.filter((entry) => entry.author === author)
						.map(({ collection, rkey }) => ({ collection, rkey }));

					await project(tx, { space, author, puts: [], deletes });
				}

				await tx.delete(tables.refusedWrites).where(eq(tables.refusedWrites.space, space));
				await tx.delete(tables.spaceRepos).where(eq(tables.spaceRepos.space, space));
				await tx.delete(tables.spaceCredentials).where(eq(tables.spaceCredentials.space, space));

				await tx
					.delete(tables.notifyRegistrations)
					.where(eq(tables.notifyRegistrations.space, space));

				await tx.delete(tables.spaces).where(eq(tables.spaces.uri, space));
			});
		},
	};
};

const NOTIFY_TOKEN_BYTES = 32;
const NOTIFY_TOKENS_IN_MEMORY = { ttlMs: 10 * 60 * 1000, maxEntries: 50_000 };

const isSameToken = (given: string, expected: string): boolean => {
	const givenBytes = Buffer.from(given);
	const expectedBytes = Buffer.from(expected);

	return givenBytes.length === expectedBytes.length && timingSafeEqual(givenBytes, expectedBytes);
};

export const drizzleNotifyTokens = ({ db, tables }: Database): NotifyTokens => {
	const inMemory = new ExpiringMap<string>(NOTIFY_TOKENS_IN_MEMORY);

	const stored = async (space: string): Promise<string | null> => {
		const [row] = await db
			.select({ token: tables.notifyRegistrations.token })
			.from(tables.notifyRegistrations)
			.where(eq(tables.notifyRegistrations.space, space))
			.limit(1);

		return row?.token ?? null;
	};

	return {
		tokenFor: async (space) => {
			const existing = await stored(space);

			if (existing) return existing;

			await db
				.insert(tables.notifyRegistrations)
				.values({ space, token: randomBytes(NOTIFY_TOKEN_BYTES).toString("base64url") })
				.onConflictDoNothing();

			const token = await stored(space);

			if (!token) throw new Error(`no notify token could be stored for ${space}`);

			return token;
		},

		matches: async (space, token) => {
			const remembered = inMemory.get(space);

			if (remembered && isSameToken(token, remembered)) return true;

			const expected = await stored(space);

			if (!expected || !isSameToken(token, expected)) return false;

			inMemory.set(space, expected);

			return true;
		},

		forget: (space) => inMemory.delete(space),
	};
};
