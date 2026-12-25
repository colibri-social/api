import { COLLECTIONS } from "@colibri-social/lexicons";
import { tidTime } from "@colibri-social/space";
import { and, eq, inArray, notExists, type SQL, sql } from "drizzle-orm";
import { burstHit, burstRefusalReason } from "./burst.js";
import type { AdmissionRefusal, ProjectionDeps, RecordRef } from "./context.js";
import { spaceContextFor } from "./context.js";
import * as bridge from "./mappers/bridge.js";
import * as channel from "./mappers/channel.js";
import * as community from "./mappers/community.js";
import * as personal from "./mappers/personal.js";
import * as placement from "./mappers/placement.js";
import * as thread from "./mappers/thread.js";
import { type ErasedProjector, erase, refusalFor } from "./projector.js";
import { type StoredEntry, storedEntry } from "./stored.js";

const ALL: ErasedProjector[] = [
	erase(community.communityProfile),
	erase(community.communitySettings),
	erase(community.category),
	erase(community.role),
	erase(community.member),
	erase(community.channel),
	erase(community.moderation),
	erase(channel.message),
	erase(channel.reaction),
	erase(channel.label),
	erase(placement.placement),
	erase(thread.thread),
	erase(bridge.registration),
	erase(thread.threadFollow),
	erase(personal.mute),
	erase(personal.block),
	erase(personal.settings),
	erase(personal.clientPreferences),
	erase(personal.composerState),
	erase(personal.spaceNotification),
	erase(personal.spaceModeration),
	erase(personal.remoteSpace),
	erase(personal.readCursors),
	erase(personal.emojiFollow),
];

const BY_COLLECTION = new Map(ALL.map((projector) => [projector.collection, projector]));

const ADMITTED = ALL.filter((projector) => projector.admission);

const AUTHZ_COLLECTIONS: ReadonlySet<string> = new Set<string>([
	COLLECTIONS.community,
	COLLECTIONS.communitySettings,
	COLLECTIONS.role,
	COLLECTIONS.member,
	COLLECTIONS.category,
	COLLECTIONS.channel,
	COLLECTIONS.thread,
	COLLECTIONS.moderation,
	COLLECTIONS.bridgeRegistration,
	COLLECTIONS.label,
]);

const announceAuthzChange = (deps: ProjectionDeps, ref: RecordRef): void => {
	const community = ref.space.community;

	if (!community || !AUTHZ_COLLECTIONS.has(ref.collection)) return;

	deps.onAuthzChanged?.({ community, collection: ref.collection });
};

export const projectedCollections = (): string[] => {
	return [...BY_COLLECTION.keys()];
};

export type SpaceChange = {
	space: string;
	author: string;
	puts: Array<{
		collection: string;
		rkey: string;
		cid: string;
		value: Record<string, unknown>;
		rev?: string;
	}>;
	deletes: Array<{ collection: string; rkey: string }>;
};

const rememberRefusal = async (deps: ProjectionDeps, ref: RecordRef, reason: string) => {
	await deps.db
		.insert(deps.tables.refusedWrites)
		.values({
			space: ref.space.uri,
			author: ref.author,
			collection: ref.collection,
			rkey: ref.rkey,
			reason,
			refusedAt: deps.now(),
		})
		.onConflictDoNothing();
};

const datedBefore = (ref: RecordRef, value: unknown, lockedAt: string): boolean => {
	const lock = Date.parse(lockedAt);
	const keyTime = tidTime(ref.rkey);
	const createdAt = (value as { createdAt?: unknown } | null)?.createdAt;
	const created = typeof createdAt === "string" ? Date.parse(createdAt) : Number.NaN;

	return keyTime !== null && keyTime < lock && created < lock;
};

export const admittedKeyOf = (collection: string, rkey: string): string => {
	return `${collection} ${rkey}`;
};

export const admittedKeys = async (
	deps: Pick<ProjectionDeps, "db" | "tables">,
	space: string,
	author: string,
): Promise<Set<string>> => {
	const keys = new Set<string>();

	for (const projector of ADMITTED) {
		if (!projector.admission) continue;

		const rows = deps.tables[projector.admission.rows];

		const found = await deps.db
			.select({ rkey: rows.rkey })
			.from(rows)
			.where(and(eq(rows.space, space), eq(rows.author, author)));

		for (const { rkey } of found) keys.add(admittedKeyOf(projector.collection, rkey));
	}

	return keys;
};

export const applyChange = async (deps: ProjectionDeps, change: SpaceChange): Promise<void> => {
	const space = spaceContextFor(change.space);

	if (!space) return;

	for (const entry of change.deletes) {
		const projector = BY_COLLECTION.get(entry.collection);

		if (!projector) continue;

		const ref: RecordRef = { space, author: change.author, ...entry, cid: "" };
		const refusal = refusalFor(projector, ref);

		if (refusal) {
			deps.onSkipped?.(ref, refusal);

			continue;
		}

		await projector.remove(deps, ref);
		announceAuthzChange(deps, ref);
	}

	const admissions = new Map<string, Promise<AdmissionRefusal | null>>();

	const admissionDecision = (projector: ErasedProjector, ref: RecordRef, value: unknown) => {
		const admit = deps.admit;

		if (!admit) return Promise.resolve(null);

		const needs = projector.admission?.needs?.(value) ?? [];
		const key = [ref.collection, ...needs].join(" ");
		const cached = admissions.get(key);

		if (cached) return cached;

		const admission = admit(deps.db, ref, needs);

		admissions.set(key, admission);

		return admission;
	};

	const burstRefusal = async (
		projector: ErasedProjector,
		ref: RecordRef,
		stored: StoredEntry | null,
	) => {
		const rows = projector.admission?.rows;
		const windows = rows ? deps.burstLimits?.[rows] : undefined;

		if (!rows || !windows || ref.author === ref.space.authority) return null;
		if (stored?.message || stored?.reaction) return null;

		const hit = await burstHit(deps, rows, ref, windows);

		if (!hit) return null;

		deps.onRateLimited?.(ref, hit);

		const reason = burstRefusalReason(hit);

		await rememberRefusal(deps, ref, reason);

		return reason;
	};

	const admissionRefusal = async (
		projector: ErasedProjector,
		ref: RecordRef,
		value: unknown,
		stored: StoredEntry | null,
	): Promise<string | null> => {
		if (!projector.admission || !deps.admit) return null;
		if (stored?.refusal) return stored.refusal;

		const refusal = await admissionDecision(projector, ref, value);

		if (!refusal) return burstRefusal(projector, ref, stored);

		// A resynced or replayed write carries no rev, so its own dates say whether it predates the lock.
		if (
			refusal.lockedAt &&
			!ref.rev &&
			datedBefore(ref, value, refusal.lockedAt) &&
			!stored?.message &&
			!stored?.reaction
		) {
			return burstRefusal(projector, ref, stored);
		}

		if (!refusal.final) return refusal.reason;
		if (deps.admittedBefore?.(ref)) return null;
		if (stored?.message || stored?.reaction) return refusal.reason;

		await rememberRefusal(deps, ref, refusal.reason);

		return refusal.reason;
	};

	for (const entry of change.puts) {
		const projector = BY_COLLECTION.get(entry.collection);

		if (!projector) continue;

		const ref: RecordRef = {
			space,
			author: change.author,
			collection: entry.collection,
			rkey: entry.rkey,
			cid: entry.cid,
			...(entry.rev ? { rev: entry.rev } : {}),
		};

		const misplaced = refusalFor(projector, ref);

		if (misplaced) {
			deps.onSkipped?.(ref, misplaced);

			continue;
		}

		const stored = projector.admission
			? await storedEntry(deps, projector.admission.rows, ref)
			: null;

		const refusal = await admissionRefusal(projector, ref, entry.value, stored);

		if (refusal) {
			deps.onSkipped?.(ref, refusal);

			continue;
		}

		const outcome = await projector.apply({ ...deps, stored }, ref, entry.value);

		if (!outcome.applied) {
			deps.onSkipped?.(ref, outcome.reason);

			continue;
		}

		announceAuthzChange(deps, ref);

		if (deps.admit) {
			await replayRefused(deps, replayScopeFor(ref, entry.value));

			for (const scope of await threadScopesOf(deps, ref)) await replayRefused(deps, scope);
		}
	}
};

type ReplayScope = { space: string } | { community: string; author: string };

const replayScopeFor = (ref: RecordRef, value: Record<string, unknown>): ReplayScope | null => {
	const community = ref.space.community;

	if (!community) return null;

	switch (ref.collection) {
		case COLLECTIONS.member:
			return { community, author: ref.rkey };
		case COLLECTIONS.moderation:
			return value.action === "unban" && typeof value.subject === "string"
				? { community, author: value.subject }
				: null;
		case COLLECTIONS.channel:
		case COLLECTIONS.thread:
			return { space: ref.space.uri };
		default:
			return null;
	}
};

// A thread's writes are judged against its channel, so they wait for the channel record too.
const threadScopesOf = async (deps: ProjectionDeps, ref: RecordRef): Promise<ReplayScope[]> => {
	if (ref.collection !== COLLECTIONS.channel) return [];

	const { threads } = deps.tables;

	const rows = await deps.db
		.select({ space: threads.space })
		.from(threads)
		.where(eq(threads.channel, ref.space.uri));

	return rows.map((row) => ({ space: row.space }));
};

const scopeFilter = (deps: ProjectionDeps, scope: ReplayScope): SQL | undefined => {
	const { records, spaces } = deps.tables;

	if ("space" in scope) return eq(records.space, scope.space);

	return and(
		eq(records.author, scope.author),
		inArray(
			records.space,
			deps.db.select({ uri: spaces.uri }).from(spaces).where(eq(spaces.community, scope.community)),
		),
	);
};

const unprojected = async (
	deps: ProjectionDeps,
	scope: ReplayScope,
	projector: ErasedProjector,
) => {
	if (!projector.admission) return [];

	const { records } = deps.tables;
	const rows = deps.tables[projector.admission.rows];

	return deps.db
		.select()
		.from(records)
		.where(
			and(
				eq(records.collection, projector.collection),
				scopeFilter(deps, scope),
				notExists(
					deps.db
						.select({ found: sql`1` })
						.from(rows)
						.where(
							and(
								eq(rows.space, records.space),
								eq(rows.author, records.author),
								eq(rows.rkey, records.rkey),
							),
						),
				),
			),
		);
};

const replayRefused = async (deps: ProjectionDeps, scope: ReplayScope | null): Promise<void> => {
	if (!scope) return;

	const changes = new Map<string, SpaceChange>();

	for (const projector of ADMITTED) {
		for (const row of await unprojected(deps, scope, projector)) {
			const key = `${row.space} ${row.author}`;

			const change = changes.get(key) ?? {
				space: row.space,
				author: row.author,
				puts: [],
				deletes: [],
			};

			change.puts.push({
				collection: row.collection,
				rkey: row.rkey,
				cid: row.cid,
				value: row.value,
			});

			changes.set(key, change);
		}
	}

	for (const change of changes.values()) await applyChange(deps, change);
};
