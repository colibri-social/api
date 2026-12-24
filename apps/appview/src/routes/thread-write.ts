import { InvalidRequestError } from "@atproto/xrpc-server";
import {
	type ActorAuthz,
	type ChannelState,
	canCloseThread,
	canDeleteThread,
	canLockThread,
	canManageThread,
	canPost,
	canRenameThread,
	has,
	Membership,
	Moderation,
	outranksPosition,
	type ThreadState,
} from "@colibri-social/community";
import { COLLECTIONS, SELF, social } from "@colibri-social/lexicons";
import { parseSpaceRef } from "@colibri-social/space";
import { threadEvent } from "../announce.js";
import type { BaseContext } from "../context-base.js";
import { toXrpcError } from "../errors.js";
import { route } from "../route.js";
import { ActorViews } from "../views/actor.js";
import { ChannelViews } from "../views/channel.js";
import {
	anchorOf,
	type ThreadRow,
	type ThreadView,
	ThreadViews,
	toThreadState,
} from "../views/thread.js";
import { moveMessages } from "./thread-move.js";
import {
	announceThread,
	forbidden,
	invalidRequest,
	isTextChannel,
	messageExists,
	storedBridged,
	threadRecord,
} from "./thread-shared.js";
import type { RouteDeps } from "./types.js";

const threadNotFound = (thread: string) => {
	return new InvalidRequestError(`no thread matches ${thread}`, "ThreadNotFound");
};

const channelNotFound = (channel: string) => {
	return new InvalidRequestError(`no channel matches ${channel}`, "ChannelNotFound");
};

const assertVisibilityHierarchy = async (
	ctx: BaseContext,
	community: string,
	authz: ActorAuthz,
	visibleToRoles: string[] | undefined,
): Promise<void> => {
	if (!visibleToRoles || visibleToRoles.length === 0) return;

	const roles = await ctx.loader.roles(community);
	const byKey = new Map(roles.map((role) => [role.rkey, role]));

	for (const rkey of visibleToRoles) {
		const role = byKey.get(rkey);

		if (!role) continue;

		if (!outranksPosition(authz, role.position)) {
			throw new InvalidRequestError(
				`you may not grant visibility to the role ${role.name}`,
				"RoleHierarchy",
			);
		}
	}
};

export const reopenThread = async (ctx: BaseContext, row: ThreadRow): Promise<void> => {
	await ctx.writer.put(row.community, {
		space: row.space,
		collection: COLLECTIONS.thread,
		rkey: SELF,
		record: threadRecord({
			name: row.name,
			channel: row.channel,
			createdBy: row.createdBy,
			createdAt: row.createdAt,
			anchor: anchorOf(row),
			visibleToRoles: row.visibleToRoles,
			visibleToMembers: row.visibleToMembers,
			closedAt: null,
			locked: row.locked,
			lockedAt: row.lockedAt,
			bridged: await storedBridged(ctx, row),
		}),
	});
};

export const registerThreadWriteRoutes = ({ server, ctx, auth }: RouteDeps): void => {
	const actors = new ActorViews(ctx);
	const channels = new ChannelViews(ctx, actors);
	const threads = new ThreadViews(ctx, channels);

	const membership = new Membership({
		db: ctx.database.db,
		tables: ctx.database.tables,
		loader: ctx.loader,
		writer: ctx.writer,
	});

	const moderation = new Moderation({
		db: ctx.database.db,
		tables: ctx.database.tables,
		loader: ctx.loader,
		writer: ctx.writer,
		membership,
	});

	const loadThread = async (space: string): Promise<ThreadRow> => {
		const row = await threads.row(space);

		if (!row) throw threadNotFound(space);

		return row;
	};

	const viewOf = async (row: ThreadRow, viewer: string): Promise<ThreadView> => {
		const authz = await ctx.loader.authz(row.community, viewer);
		const view = await threads.view(row, authz, viewer);

		if (!view) throw forbidden("the requester may not read this thread");

		return view;
	};

	const openerCheck = async (
		row: ThreadRow,
		authz: ActorAuthz,
	): Promise<
		(check: (authz: ActorAuthz, channel: ChannelState, thread: ThreadState) => boolean) => boolean
	> => {
		const channel = await ctx.loader.channel(row.channel);
		const state = toThreadState(row);

		return (check) => (channel ? check(authz, channel, state) : canManageThread(authz, channel));
	};

	const requireChannel = async (space: string): Promise<ChannelState> => {
		const channel = await ctx.loader.channel(space);

		if (!channel) throw channelNotFound(space);

		return channel;
	};

	route(server, social.colibri.beta.thread.create, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => {
			try {
				const actor = caller.credentials.did;
				const community = input.body.community;

				if (!(await ctx.loader.community(community))) {
					throw new InvalidRequestError(`no community matches ${community}`, "CommunityNotFound");
				}

				if (parseSpaceRef(input.body.channel).authority !== community) {
					throw invalidRequest("that channel belongs to another community");
				}

				const authz = await ctx.loader.authz(community, actor);
				const channel = await requireChannel(input.body.channel);

				if (!has(authz, "thread.create", channel)) {
					throw forbidden("you lack the thread.create permission");
				}

				if (!canPost(authz, channel)) throw forbidden("you may not post in that channel");

				await assertVisibilityHierarchy(ctx, community, authz, input.body.visibleToRoles);

				const anchor = input.body.anchor;

				if (anchor) {
					if (anchor.space !== input.body.channel) {
						throw invalidRequest("the anchor message is not in that channel");
					}

					if (!(await messageExists(ctx, anchor.space, anchor.did, anchor.rkey))) {
						throw new InvalidRequestError(
							`no message ${anchor.rkey} by ${anchor.did} in ${anchor.space}`,
							"MessageNotFound",
						);
					}
				}

				const host = await ctx.credentials.connect(community);
				const { space } = await ctx.provisioner.createThreadSpace(host, community);

				await ctx.writer.put(community, {
					space,
					collection: COLLECTIONS.thread,
					rkey: SELF,
					record: threadRecord({
						name: input.body.name,
						channel: input.body.channel,
						createdBy: actor,
						createdAt: new Date().toISOString(),
						anchor: anchor
							? {
									space: anchor.space,
									did: anchor.did,
									rkey: anchor.rkey,
									cid: anchor.cid ?? null,
								}
							: null,
						visibleToRoles: input.body.visibleToRoles ? [...input.body.visibleToRoles] : [],
						visibleToMembers: input.body.visibleToMembers ? [...input.body.visibleToMembers] : [],
						closedAt: null,
						locked: false,
						lockedAt: null,
					}),
				});

				const row = await loadThread(space);
				const thread = await viewOf(row, actor);

				await announceThread(ctx, row, "create");

				return { encoding: "application/json" as const, body: { thread } };
			} catch (error) {
				throw toXrpcError(error);
			}
		},
	});

	route(server, social.colibri.beta.thread.update, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => {
			try {
				const actor = caller.credentials.did;
				const existing = await loadThread(input.body.thread);
				const authz = await ctx.loader.authz(existing.community, actor);

				const allows = await openerCheck(existing, authz);
				const parent = await ctx.loader.channel(existing.channel);
				const { name, closed, locked } = input.body;

				const changesVisibility =
					input.body.visibleToRoles !== undefined || input.body.visibleToMembers !== undefined;

				const changesLock = locked !== undefined && locked !== existing.locked;
				const changesClosed = closed !== undefined && closed !== (existing.closedAt !== null);

				const permitted =
					(!changesVisibility || canManageThread(authz, parent)) &&
					(name === undefined || allows(canRenameThread)) &&
					(!changesClosed || allows(canCloseThread)) &&
					(!changesLock || canLockThread(authz, parent));

				if (!permitted) throw forbidden("you may not change this thread");

				await assertVisibilityHierarchy(
					ctx,
					existing.community,
					authz,
					input.body.visibleToRoles ? [...input.body.visibleToRoles] : undefined,
				);

				const visibleToRoles = input.body.visibleToRoles
					? [...input.body.visibleToRoles]
					: existing.visibleToRoles;

				const visibleToMembers = input.body.visibleToMembers
					? [...input.body.visibleToMembers]
					: existing.visibleToMembers;

				const closedAt = changesClosed
					? closed
						? new Date().toISOString()
						: null
					: existing.closedAt;

				const lockedAt = changesLock
					? locked
						? new Date().toISOString()
						: null
					: existing.lockedAt;

				await ctx.writer.put(existing.community, {
					space: existing.space,
					collection: COLLECTIONS.thread,
					rkey: SELF,
					record: threadRecord({
						name: name ?? existing.name,
						channel: existing.channel,
						createdBy: existing.createdBy,
						createdAt: existing.createdAt,
						anchor: anchorOf(existing),
						visibleToRoles,
						visibleToMembers,
						closedAt,
						locked: locked ?? existing.locked,
						lockedAt,
						bridged: await storedBridged(ctx, existing),
					}),
				});

				const row = await loadThread(existing.space);
				const thread = await viewOf(row, actor);

				await announceThread(ctx, row, "update");

				if (changesVisibility || changesLock) {
					ctx.authzChanges.publish({
						community: existing.community,
						collection: COLLECTIONS.thread,
					});
				}

				return { encoding: "application/json" as const, body: { thread } };
			} catch (error) {
				throw toXrpcError(error);
			}
		},
	});

	route(server, social.colibri.beta.thread.repoint, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => {
			try {
				return {
					encoding: "application/json" as const,
					body: await repointThread({ ctx, threads }, caller.credentials.did, input.body),
				};
			} catch (error) {
				throw toXrpcError(error);
			}
		},
	});

	route(server, social.colibri.beta.thread.delete, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => {
			try {
				const existing = await loadThread(input.body.thread);
				const authz = await ctx.loader.authz(existing.community, caller.credentials.did);
				const allows = await openerCheck(existing, authz);

				if (!allows(canDeleteThread)) throw forbidden("you may not delete this thread");

				const host = await ctx.credentials.connect(existing.community);

				await ctx.provisioner.deleteThread(host, existing.space);

				announceThreadDeleted(ctx, existing);

				return { encoding: "application/json" as const, body: {} };
			} catch (error) {
				throw toXrpcError(error);
			}
		},
	});

	route(server, social.colibri.beta.thread.moveMessages, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) => {
			try {
				return {
					encoding: "application/json" as const,
					body: await moveMessages(
						{ ctx, channels, threads, moderation },
						caller.credentials.did,
						input.body,
					),
				};
			} catch (error) {
				throw toXrpcError(error);
			}
		},
	});
};

export type RepointThreadDeps = {
	ctx: BaseContext;
	threads: ThreadViews;
};

export const repointThread = async (
	{ ctx, threads }: RepointThreadDeps,
	actor: string,
	input: social.colibri.beta.thread.repoint.$InputBody,
): Promise<social.colibri.beta.thread.repoint.$OutputBody> => {
	const existing = await threads.row(input.thread);

	if (!existing) throw threadNotFound(input.thread);

	const authz = await ctx.loader.authz(existing.community, actor);
	const anchor = input.anchor;
	const manages = canManageThread(authz, await ctx.loader.channel(existing.channel));

	if (!manages && !(anchor && existing.anchorAuthor === actor && anchor.did === actor)) {
		throw forbidden("you lack the thread.manage permission");
	}

	if (input.channel === existing.channel && !anchor) {
		throw invalidRequest("the thread is already in that channel");
	}

	if (parseSpaceRef(input.channel).authority !== existing.community) {
		throw invalidRequest("that channel belongs to another community");
	}

	if (!isTextChannel(input.channel)) {
		throw invalidRequest("a thread can only sit beside a text channel");
	}

	const target = await ctx.loader.channel(input.channel);

	if (!target) throw channelNotFound(input.channel);

	if (!manages && !canPost(authz, target)) {
		throw forbidden("you may not post in that channel");
	}

	if (anchor && anchor.space !== input.channel) {
		throw invalidRequest("the anchor message is not in that channel");
	}

	await ctx.writer.put(existing.community, {
		space: existing.space,
		collection: COLLECTIONS.thread,
		rkey: SELF,
		record: threadRecord({
			name: existing.name,
			channel: input.channel,
			createdBy: existing.createdBy,
			createdAt: existing.createdAt,
			anchor: anchor
				? { space: anchor.space, did: anchor.did, rkey: anchor.rkey, cid: anchor.cid ?? null }
				: anchorOf(existing),
			visibleToRoles: existing.visibleToRoles,
			visibleToMembers: existing.visibleToMembers,
			closedAt: existing.closedAt,
			locked: existing.locked,
			lockedAt: existing.lockedAt,
			bridged: await storedBridged(ctx, existing),
		}),
	});

	const row = await threads.row(existing.space);

	if (!row) throw threadNotFound(existing.space);

	await announceThread(ctx, row, "update", "gone");
	ctx.authzChanges.publish({ community: existing.community, collection: COLLECTIONS.thread });

	const thread = await threads.view(row, await ctx.loader.authz(row.community, actor), actor);

	if (!thread) throw forbidden("the requester may not read this thread");

	return { thread };
};

export const announceThreadDeleted = (
	ctx: BaseContext,
	row: Pick<ThreadRow, "community" | "channel" | "space">,
): void => {
	const frame = threadEvent("delete", row.community, { channel: row.channel, space: row.space });

	ctx.announce.toCommunity(row.community, frame);
	ctx.announce.toBridges(row.community, frame);
	ctx.announce.threadDeleted(row.space);
};
