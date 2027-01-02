import { InvalidRequestError } from "@atproto/xrpc-server";
import {
	type ActorAuthz,
	canManageThread,
	canPost,
	canRead,
	has,
	type Moderation,
} from "@colibri-social/community";
import {
	COLLECTIONS,
	isThreadSpaceType,
	LABEL_VALUES,
	SELF,
	type social,
	spaceTypeOf,
} from "@colibri-social/lexicons";
import { messageRefKey } from "@colibri-social/projections";
import { nextTid, parseSpaceRef } from "@colibri-social/space";
import { and, asc, eq } from "drizzle-orm";
import { labelEvent, messageGone } from "../announce.js";
import type { BaseContext } from "../context-base.js";
import { messageHomes } from "../message-place.js";
import type { ChannelViews } from "../views/channel.js";
import { anchorOf, type ThreadRow, type ThreadViews } from "../views/thread.js";
import { publishThreadToUser } from "../views/thread-follows.js";
import {
	announceThread,
	forbidden,
	invalidRequest,
	isTextChannel,
	messageExists,
	storedBridged,
	threadRecord,
} from "./thread-shared.js";

type MoveMessagesDeps = {
	ctx: BaseContext;
	channels: ChannelViews;
	threads: ThreadViews;
	moderation: Moderation;
};

type PlacedSubject = {
	subject: social.colibri.beta.thread.moveMessages.$InputBody["subjects"][number];
	home: string;
	from: string;
};

export const moveMessages = async (
	{ ctx, channels, threads, moderation }: MoveMessagesDeps,
	actor: string,
	input: social.colibri.beta.thread.moveMessages.$InputBody,
): Promise<social.colibri.beta.thread.moveMessages.$OutputBody> => {
	const source = parseSpaceRef(input.source);
	const destination = parseSpaceRef(input.destination);

	if (source.authority !== destination.authority) {
		throw invalidRequest("a message can only move within one community");
	}

	const community = source.authority;
	const authz = await ctx.loader.authz(community, actor);
	const origin = await ctx.loader.spaceStates(source.uri, source.spaceType);

	if (!has(authz, "thread.move", origin.channel)) {
		throw forbidden("you lack the thread.move permission");
	}

	await requireReadable(ctx, source.uri, source.spaceType, authz);
	await requirePostable(ctx, destination.uri, destination.spaceType, authz);

	const placed = await placeSubjects(ctx, community, input);
	const batch = nextTid();
	const left = new Map<string, Set<string>>();

	for (const { subject, home, from } of placed) {
		if (from !== home) {
			left.set(from, (left.get(from) ?? new Set()).add(subject.did));
		}

		if (home === destination.uri) {
			await restoreMessage({ ctx, channels, moderation }, community, { subject, home, from });

			continue;
		}

		await moderation.applyLabel(
			community,
			home,
			{ did: subject.did, collection: subject.collection, rkey: subject.rkey },
			LABEL_VALUES.moved,
			{
				destination: destination.uri,
				batch,
				...(input.reason ? { reason: input.reason } : {}),
			},
		);

		if (from !== home) ctx.announce.toChannel(from, messageGone(from, subject));

		ctx.announce.toChannel(
			home,
			labelEvent("create", home, community, subject, LABEL_VALUES.moved),
		);

		const moved = await channels.message(
			home,
			null,
			{ author: subject.did, rkey: subject.rkey },
			destination.uri,
		);

		if (moved) {
			ctx.announce.message(destination.uri, "create", moved);
		}
	}

	for (const [space, authors] of left) {
		await touchThread(ctx, space, community);

		for (const author of authors) await publishThreadToUser(ctx, threads, space, author);
	}

	const arrived = placed.filter(({ home }) => home !== destination.uri);

	if (arrived.length > 0) await touchThread(ctx, destination.uri, community);

	for (const author of new Set(arrived.map(({ subject }) => subject.did))) {
		await publishThreadToUser(ctx, threads, destination.uri, author);
	}

	const channel = await channelHolding(ctx, destination.uri);

	if (channel) {
		for (const message of placed) await carryThreads(ctx, threads, message, channel);
	}

	return { batch, count: placed.length };
};

const placeSubjects = async (
	ctx: BaseContext,
	community: string,
	input: social.colibri.beta.thread.moveMessages.$InputBody,
): Promise<PlacedSubject[]> => {
	const source = parseSpaceRef(input.source).uri;
	const returning = source === parseSpaceRef(input.destination).uri;

	if (input.subjects.some((subject) => subject.collection !== COLLECTIONS.message)) {
		throw invalidRequest("only messages can be moved");
	}

	const subjects = [
		...new Map(
			input.subjects.map((subject) => [messageRefKey(subject.did, subject.rkey), subject]),
		).values(),
	];

	const homes = returning
		? new Map<string, string>()
		: await messageHomes(ctx, community, source, subjects);

	const placed: PlacedSubject[] = [];

	for (const subject of subjects) {
		const home = returning
			? (await messageExists(ctx, source, subject.did, subject.rkey))
				? source
				: undefined
			: homes.get(messageRefKey(subject.did, subject.rkey));

		if (!home) {
			throw new InvalidRequestError(
				`no message ${subject.rkey} by ${subject.did} in ${source}`,
				"MessageNotFound",
			);
		}

		const from = returning ? await movedDestination(ctx, community, source, subject) : source;

		if (!from) {
			throw invalidRequest("the destination is the space the messages are already in");
		}

		placed.push({ subject, home, from });
	}

	return placed;
};

const restoreMessage = async (
	{ ctx, channels, moderation }: Pick<MoveMessagesDeps, "ctx" | "channels" | "moderation">,
	community: string,
	{ subject, home, from }: PlacedSubject,
): Promise<void> => {
	await moderation.negateLabel(
		community,
		home,
		{ did: subject.did, collection: subject.collection, rkey: subject.rkey },
		LABEL_VALUES.moved,
	);

	ctx.announce.toChannel(home, labelEvent("negate", home, community, subject, LABEL_VALUES.moved));

	ctx.announce.toChannel(from, messageGone(from, subject));

	const back = await channels.message(home, null, {
		author: subject.did,
		rkey: subject.rkey,
	});

	if (back) {
		ctx.announce.message(home, "create", back);
	}
};

const channelHolding = async (ctx: BaseContext, space: string): Promise<string | undefined> => {
	if (isTextChannel(space)) return space;

	return (await ctx.loader.threadRow(space))?.channel;
};

const carryThreads = async (
	ctx: BaseContext,
	threads: ThreadViews,
	{ subject, home, from }: PlacedSubject,
	destination: string,
): Promise<void> => {
	const anchored = await ctx.loader.threadsAnchoredAt(home, subject.did, subject.rkey);

	if (anchored.length === 0) return;

	const origin = await channelHolding(ctx, from);

	if (origin === destination) return;

	for (const row of anchored) {
		if (row.channel === origin) await carryThread(ctx, threads, row, destination);
	}
};

const carryThread = async (
	ctx: BaseContext,
	threads: ThreadViews,
	row: ThreadRow,
	destination: string,
): Promise<void> => {
	await ctx.writer.put(row.community, {
		space: row.space,
		collection: COLLECTIONS.thread,
		rkey: SELF,
		record: threadRecord({
			name: row.name,
			channel: destination,
			createdBy: row.createdBy,
			createdAt: row.createdAt,
			anchor: anchorOf(row),
			visibleToRoles: row.visibleToRoles,
			visibleToMembers: row.visibleToMembers,
			closedAt: row.closedAt,
			locked: row.locked,
			lockedAt: row.lockedAt,
			bridged: await storedBridged(ctx, row),
		}),
	});

	const moved = await threads.row(row.space);

	if (!moved) return;

	await announceThread(ctx, moved, "update", "gone");
	ctx.authzChanges.publish({ community: row.community, collection: COLLECTIONS.thread });
};

const requireReadable = async (
	ctx: BaseContext,
	space: string,
	spaceType: string,
	authz: ActorAuthz,
): Promise<void> => {
	const states = await ctx.loader.spaceStates(space, spaceType);

	if (!states.channel) throw new InvalidRequestError(`no space at ${space}`, "SpaceNotFound");
	if (!canRead(authz, states.channel)) throw forbidden("you may not read that space");
};

const requirePostable = async (
	ctx: BaseContext,
	space: string,
	spaceType: string,
	authz: ActorAuthz,
): Promise<void> => {
	const states = await ctx.loader.spaceStates(space, spaceType);

	if (!states.channel) throw new InvalidRequestError(`no space at ${space}`, "SpaceNotFound");
	if (!canPost(authz, states.channel)) throw forbidden("you may not post in that space");

	if (states.thread?.locked && !canManageThread(authz, states.channel)) {
		throw forbidden("that thread is locked");
	}
};

const movedDestination = async (
	ctx: BaseContext,
	community: string,
	space: string,
	subject: { did: string; rkey: string },
): Promise<string | undefined> => {
	const table = ctx.database.tables.labels;

	const rows = await ctx.database.db
		.select()
		.from(table)
		.where(
			and(
				eq(table.space, space),
				eq(table.src, community),
				eq(table.subjectDid, subject.did),
				eq(table.subjectRkey, subject.rkey),
				eq(table.val, LABEL_VALUES.moved),
			),
		)
		.orderBy(asc(table.rkey));

	const latest = rows.at(-1);

	if (!latest || latest.negated || !latest.destination) return undefined;

	return latest.destination;
};

const touchThread = async (ctx: BaseContext, space: string, community: string): Promise<void> => {
	if (!isThreadSpaceType(spaceTypeOf(space) ?? "")) return;

	const table = ctx.database.tables.threads;
	const lastActivityAt = new Date().toISOString();

	await ctx.database.db.update(table).set({ lastActivityAt }).where(eq(table.space, space));

	ctx.announce.thread({
		community,
		space,
		event: "activity",
		lastActivityAt,
		whenHidden: "bare",
		bridges: false,
	});
};
