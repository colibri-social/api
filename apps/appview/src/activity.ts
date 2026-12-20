import { isValidNsid } from "@atproto/syntax";
import { blobCid, COLLECTIONS, SELF, social } from "@colibri-social/lexicons";
import { PdsClient } from "@colibri-social/space";
import { and, eq, lte, ne } from "drizzle-orm";
import {
	type ActivityMapper,
	ATRADIO_STATUS_COLLECTION,
	GAMES_STATUS_COLLECTION,
	getActivityMapper,
	httpUrl,
	MAPPABLE_ACTIVITIES,
	ROCKSKY_STATUS_COLLECTION,
	TEAL_ALPHA_STATUS_COLLECTION,
	TEAL_STATUS_COLLECTION,
} from "./activity-mapper.js";
import { announceToCommunities, presenceEvent } from "./announce.js";
import type { AppContext } from "./context.js";
import { presenceOf } from "./presence.js";
import { loadActorActivities } from "./views/activity.js";

export const ACTIVITY_COLLECTIONS = [
	social.colibri.beta.presence.activity.$type,
	TEAL_STATUS_COLLECTION,
	TEAL_ALPHA_STATUS_COLLECTION,
	ROCKSKY_STATUS_COLLECTION,
	ATRADIO_STATUS_COLLECTION,
	GAMES_STATUS_COLLECTION,
];

const queues = new Map<string, Promise<void>>();

const enqueue = (did: string, work: () => Promise<void>): Promise<void> => {
	const previous = queues.get(did) ?? Promise.resolve();
	const next = previous.then(work);
	const settled = next.catch(() => undefined);

	queues.set(did, settled);

	void settled.then(() => {
		if (queues.get(did) === settled) queues.delete(did);
	});

	return next;
};

export const saveActivityRecord = (
	ctx: AppContext,
	did: string,
	collection: string,
	rkey: string,
	record: unknown,
): Promise<void> => {
	return enqueue(did, async () => {
		const mapper = getActivityMapper(collection);

		if (!mapper) return;

		if (collection === COLLECTIONS.presenceActivity && !isValidNsid(rkey)) {
			return;
		}

		if (!(await sharesActivity(ctx, did))) return;

		const activity = await mapper.map(record, Date.now(), ctx);

		if (!activity) {
			if (await removeRecord(ctx, did, collection, rkey)) {
				await announceActivities(ctx, did);
			}

			return;
		}

		if (mapper.type === "newest") await removeOtherRecords(ctx, did, collection, rkey);

		await storeActivity(ctx, did, collection, rkey, activity);
		await announceActivities(ctx, did);
	});
};

const storeActivity = async (
	ctx: AppContext,
	did: string,
	collection: string,
	rkey: string,
	activity: social.colibri.beta.presence.activity.Main,
): Promise<void> => {
	const partySessionId = activity.party?.session || null;

	let resolvedImageUri: string | undefined = httpUrl(activity.imageUri)
		? activity.imageUri
		: undefined;

	if (!resolvedImageUri && activity.image) {
		const cid = blobCid(activity.image);
		const pds = (await ctx.identity.resolveDid(did).catch(() => null))?.pds;

		if (cid && pds) {
			resolvedImageUri = `${pds}/xrpc/com.atproto.sync.getBlob?did=${did}&cid=${cid}`;
		}
	}

	const row = {
		did,
		collection,
		key: rkey,
		partySessionId,
		activity: {
			...activity,
			imageUri: resolvedImageUri,
		},
		expiresAt: new Date(activity.expiresAt).toISOString(),
	};

	await ctx.database.db
		.insert(ctx.database.tables.actorActivities)
		.values(row)
		.onConflictDoUpdate({
			target: [
				ctx.database.tables.actorActivities.did,
				ctx.database.tables.actorActivities.collection,
				ctx.database.tables.actorActivities.key,
			],
			set: row,
		});
};

export const clearActivityRecord = (
	ctx: AppContext,
	did: string,
	collection: string,
	rkey: string,
): Promise<void> => {
	return enqueue(did, async () => {
		if (await removeRecord(ctx, did, collection, rkey)) {
			await announceActivities(ctx, did);
		}
	});
};

const removeRecord = async (
	ctx: AppContext,
	did: string,
	collection: string,
	rkey: string,
): Promise<boolean> => {
	const { db, tables } = ctx.database;

	const removed = await db
		.delete(tables.actorActivities)
		.where(
			and(
				eq(tables.actorActivities.did, did),
				eq(tables.actorActivities.collection, collection),
				eq(tables.actorActivities.key, rkey),
			),
		)
		.returning();

	return removed.length > 0;
};

const removeOtherRecords = async (
	ctx: AppContext,
	did: string,
	collection: string,
	rkey: string,
): Promise<void> => {
	const { db, tables } = ctx.database;

	await db
		.delete(tables.actorActivities)
		.where(
			and(
				eq(tables.actorActivities.did, did),
				eq(tables.actorActivities.collection, collection),
				ne(tables.actorActivities.key, rkey),
			),
		);
};

export const clearActivities = (ctx: AppContext, did: string): Promise<void> => {
	return enqueue(did, async () => {
		if (await removeActivities(ctx, did)) {
			await announceActivities(ctx, did);
		}
	});
};

const removeActivities = async (ctx: AppContext, did: string): Promise<boolean> => {
	const { db, tables } = ctx.database;

	const removed = await db
		.delete(tables.actorActivities)
		.where(and(eq(tables.actorActivities.did, did)))
		.returning();

	return removed.length > 0;
};

export const setActivitySharing = async (
	ctx: AppContext,
	did: string,
	sharing: boolean,
): Promise<void> => {
	if (!sharing) {
		await clearActivities(ctx, did);

		return;
	}

	await backfillActivity(ctx, did);
};

export const backfillActivity = (ctx: AppContext, did: string): Promise<void> => {
	return enqueue(did, async () => {
		if (!(await sharesActivity(ctx, did))) return;
		if (await refill(ctx, did)) await announceActivities(ctx, did);
	});
};

type FetchedRecord = { rkey: string; value: unknown };

const refill = async (ctx: AppContext, did: string) => {
	const pds = (await ctx.identity.resolveDid(did).catch(() => null))?.pds;

	if (!pds) return false;

	const client = new PdsClient({ service: pds });
	const now = Date.now();

	type MappedRecord = {
		collection: string;
		rkey: string;
		activity: social.colibri.beta.presence.activity.Main;
	};

	const records: MappedRecord[] = [];

	for (const mapper of MAPPABLE_ACTIVITIES) {
		const fetched = await fetchRecords(client, mapper, did);

		if (fetched == null) continue;

		for (const { rkey, value } of fetched) {
			const activity = await mapper.map(value, now, ctx);

			if (mapper.type === "nsid" && !isValidNsid(rkey)) continue;
			if (activity) records.push({ collection: mapper.collection, rkey, activity });
		}
	}

	for (const { collection, rkey, activity } of records) {
		await storeActivity(ctx, did, collection, rkey, activity);
	}

	return records.length > 0;
};

const fetchRecords = (client: PdsClient, mapper: ActivityMapper, did: string) => {
	switch (mapper.type) {
		case "self":
			return getSelfRecord(client, mapper, did);
		case "newest":
			return getNewestRecord(client, mapper, did);
		case "nsid":
			return getAllRecords(client, mapper, did);
	}
};

const getSelfRecord = async (
	client: PdsClient,
	mapper: ActivityMapper,
	did: string,
): Promise<FetchedRecord[] | null> => {
	return await client
		.getPublicRecord<{ value: unknown }>(did, mapper.collection, SELF)
		.then((found) => [{ rkey: SELF, value: found.value }])
		.catch(() => []);
};

const getNewestRecord = async (
	client: PdsClient,
	mapper: ActivityMapper,
	did: string,
): Promise<FetchedRecord[] | null> => {
	const page = await client
		.listPublicRecords<unknown>(did, mapper.collection, { limit: 1 })
		.catch(() => null);

	if (page == null) return null;

	const record = page?.records[0] ?? null;

	if (record == null) return [];

	return [
		{
			rkey: record.uri.split("/").pop() as string,
			value: record.value,
		},
	];
};

const getAllRecords = async (
	client: PdsClient,
	mapper: ActivityMapper,
	did: string,
): Promise<FetchedRecord[] | null> => {
	const page = await client
		.listPublicRecords<unknown>(did, mapper.collection, { limit: 50 })
		.catch(() => null);

	if (!page) return null;

	return page.records.map((record) => ({
		rkey: record.uri.split("/").pop() ?? "",
		value: record.value,
	}));
};

const sharesActivity = async (ctx: AppContext, did: string): Promise<boolean> => {
	const [row] = await ctx.database.db
		.select({ shareActivity: ctx.database.tables.actorSettings.shareActivity })
		.from(ctx.database.tables.actorSettings)
		.where(eq(ctx.database.tables.actorSettings.did, did))
		.limit(1);

	return row?.shareActivity === true;
};

export const announceActivities = async (ctx: AppContext, did: string): Promise<void> => {
	const [presence] = await ctx.database.db
		.select()
		.from(ctx.database.tables.userPresence)
		.where(eq(ctx.database.tables.userPresence.did, did))
		.limit(1);

	const activities = await loadActorActivities(ctx, did);

	const view = presenceOf(
		presence ?? {
			derivedState: "offline",
			requestedState: null,
			statusText: null,
			statusEmoji: null,
			statusCustomEmoji: null,
			statusExpiresAt: null,
			statusShowWhileOffline: false,
		},
		activities,
	);

	await announceToCommunities(ctx, did, presenceEvent(did, view));
};

const removeLapsed = (ctx: AppContext, did: string, now: string): Promise<void> => {
	return enqueue(did, async () => {
		const { db, tables } = ctx.database;

		const removed = await db
			.delete(tables.actorActivities)
			.where(and(eq(tables.actorActivities.did, did), lte(tables.actorActivities.expiresAt, now)))
			.returning();

		if (removed.length === 0) return;

		await announceActivities(ctx, did);
	});
};

export const sweepLapsedActivities = async (ctx: AppContext): Promise<number> => {
	const now = new Date().toISOString();

	const lapsed = await ctx.database.db
		.select({ did: ctx.database.tables.actorActivities.did })
		.from(ctx.database.tables.actorActivities)
		.where(lte(ctx.database.tables.actorActivities.expiresAt, now));

	const dids = [...new Set(lapsed.map((row) => row.did))];

	for (const did of dids) await removeLapsed(ctx, did, now);

	return dids.length;
};

const ACTIVITY_SWEEP_MS = 30_000;

export class ActivitySweeper {
	private timer: NodeJS.Timeout | null = null;

	constructor(
		private readonly ctx: AppContext,
		private readonly intervalMs = ACTIVITY_SWEEP_MS,
	) {}

	start(): void {
		if (this.timer) return;

		this.timer = setInterval(() => {
			void sweepLapsedActivities(this.ctx).catch((error: unknown) =>
				this.ctx.log.warn({ err: error }, "activity.sweepFailed"),
			);
		}, this.intervalMs);

		this.timer.unref?.();
	}

	stop(): void {
		if (!this.timer) return;

		clearInterval(this.timer);
		this.timer = null;
	}
}
