import { InvalidRequestError } from "@atproto/xrpc-server";
import { Membership } from "@colibri-social/community";
import { MissingPdsError } from "@colibri-social/identity";
import { and, eq } from "drizzle-orm";
import type { AppContext } from "./context.js";
import { joinCommunityAndAnnounce } from "./routes/community-membership.js";
import { ActorViews } from "./views/actor.js";

export type DefaultCommunity = {
	ensure: (did: string) => Promise<void>;
};

export type DefaultCommunityOptions = {
	now?: () => number;
};

const SEED_BATCH_SIZE = 500;

export const RETRY_AFTER_MS = 5 * 60_000;

export const MISSING_RECHECK_MS = 10 * 60_000;

const SETTLED_FAILURES: ReadonlySet<string> = new Set(["AlreadyMember", "Banned"]);

const isSettled = (error: unknown) => {
	return error instanceof InvalidRequestError && SETTLED_FAILURES.has(error.customErrorName ?? "");
};

const isMissingCommunity = (error: unknown) => {
	return error instanceof InvalidRequestError && error.customErrorName === "CommunityNotFound";
};

export const createDefaultCommunity = (
	ctx: AppContext,
	membership: Membership = new Membership({
		db: ctx.database.db,
		tables: ctx.database.tables,
		loader: ctx.loader,
		writer: ctx.writer,
	}),
	options: DefaultCommunityOptions = {},
): DefaultCommunity => {
	const community = ctx.config.DEFAULT_COMMUNITY_DID;
	const now = options.now ?? Date.now;
	const { db, tables } = ctx.database;
	const actors = new ActorViews(ctx);
	const settled = new Set<string>();
	const pending = new Map<string, Promise<void>>();
	const retryAt = new Map<string, number>();
	let missingUntil = 0;

	const granted = async (target: string, did: string) => {
		const [row] = await db
			.select({ did: tables.defaultCommunityGrants.did })
			.from(tables.defaultCommunityGrants)
			.where(
				and(
					eq(tables.defaultCommunityGrants.community, target),
					eq(tables.defaultCommunityGrants.did, did),
				),
			)
			.limit(1);

		return row !== undefined;
	};

	const grant = async (target: string, did: string) => {
		await db
			.insert(tables.defaultCommunityGrants)
			.values({
				community: target,
				did,
				grantedAt: new Date().toISOString(),
			})
			.onConflictDoNothing();
	};

	const holdsBridgeRegistration = async (did: string) => {
		const [row] = await db
			.select({ id: tables.bridgeRegistrations.id })
			.from(tables.bridgeRegistrations)
			.where(eq(tables.bridgeRegistrations.bridge, did))
			.limit(1);

		return row !== undefined;
	};

	const hasNoPds = async (did: string) => {
		try {
			await ctx.identity.resolveDid(did);

			return false;
		} catch (error) {
			if (error instanceof MissingPdsError) return true;

			throw error;
		}
	};

	const skipReason = async (did: string) => {
		if (await holdsBridgeRegistration(did)) return "bridge";
		if (await hasNoPds(did)) return "noPds";
		if (await actors.isBot(did)) return "bot";

		return undefined;
	};

	const admit = async (target: string, did: string) => {
		if (did === target) return;
		if (await granted(target, did)) return;

		const reason = await skipReason(did);

		if (reason) {
			ctx.log.info({ community: target, did, reason }, "defaultCommunity.skipped");

			await grant(target, did);

			return;
		}

		try {
			const body = await joinCommunityAndAnnounce(ctx, actors, membership, did, target);

			ctx.log.info({ community: target, did, status: body.status }, "defaultCommunity.joined");
		} catch (error) {
			if (!isSettled(error)) throw error;
		}

		await grant(target, did);
	};

	const markMissing = (target: string) => {
		if (missingUntil === 0) {
			ctx.log.warn({ community: target }, "defaultCommunity.missing");
		}

		missingUntil = now() + MISSING_RECHECK_MS;
	};

	const ensure = async (did: string) => {
		if (!community || settled.has(did)) return;
		if (now() < missingUntil || now() < (retryAt.get(did) ?? 0)) return;

		const running = pending.get(did);

		if (running) return running;

		const run = admit(community, did)
			.then(
				() => {
					settled.add(did);
					retryAt.delete(did);
					missingUntil = 0;
				},
				(error: unknown) => {
					if (isMissingCommunity(error)) {
						markMissing(community);

						return;
					}

					retryAt.set(did, now() + RETRY_AFTER_MS);

					throw error;
				},
			)
			.finally(() => {
				pending.delete(did);
			});

		pending.set(did, run);

		return run;
	};

	return { ensure };
};

export const seedDefaultCommunityGrants = async (ctx: AppContext): Promise<number> => {
	const community = ctx.config.DEFAULT_COMMUNITY_DID;

	if (!community) return 0;

	const { db, tables } = ctx.database;
	const grantedAt = new Date().toISOString();

	const members = await db
		.select({ did: tables.members.did })
		.from(tables.members)
		.where(eq(tables.members.community, community));

	for (let start = 0; start < members.length; start += SEED_BATCH_SIZE) {
		const batch = members.slice(start, start + SEED_BATCH_SIZE);

		await db
			.insert(tables.defaultCommunityGrants)
			.values(batch.map(({ did }) => ({ community, did, grantedAt })))
			.onConflictDoNothing();
	}

	return members.length;
};
