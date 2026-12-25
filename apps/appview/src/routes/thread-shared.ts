import { InvalidRequestError } from "@atproto/xrpc-server";
import { CHANNEL_SPACE_TYPES, COLLECTIONS, SELF, spaceTypeOf } from "@colibri-social/lexicons";
import { parseSpaceRef } from "@colibri-social/space";
import { and, eq } from "drizzle-orm";
import type { ThreadRecipe } from "../announce.js";
import type { BaseContext } from "../context-base.js";
import { messagePlace } from "../message-place.js";
import type { anchorOf, ThreadRow } from "../views/thread.js";

export const forbidden = (message: string) => {
	return new InvalidRequestError(message, "Forbidden");
};

export const invalidRequest = (message: string) => {
	return new InvalidRequestError(message, "InvalidRequest");
};

export const isTextChannel = (space: string): boolean => {
	return (CHANNEL_SPACE_TYPES as readonly string[]).includes(spaceTypeOf(space) ?? "");
};

export const threadRecord = (
	row: Pick<ThreadRow, "name" | "channel" | "createdBy" | "createdAt"> & {
		anchor: ReturnType<typeof anchorOf>;
		visibleToRoles: string[];
		visibleToMembers: string[];
		closedAt: string | null;
		locked: boolean;
		lockedAt: string | null;
		bridged?: Record<string, unknown>;
	},
) => {
	return {
		$type: COLLECTIONS.thread,
		name: row.name,
		channel: row.channel,
		createdBy: row.createdBy,
		createdAt: row.createdAt,
		...(row.anchor
			? {
					anchor: {
						space: row.anchor.space,
						did: row.anchor.did,
						rkey: row.anchor.rkey,
						...(row.anchor.cid ? { cid: row.anchor.cid } : {}),
					},
				}
			: {}),
		...(row.visibleToRoles.length ? { visibleToRoles: row.visibleToRoles } : {}),
		...(row.visibleToMembers.length ? { visibleToMembers: row.visibleToMembers } : {}),
		...(row.closedAt ? { closedAt: row.closedAt } : {}),
		...(row.locked ? { locked: true } : {}),
		...(row.locked && row.lockedAt ? { lockedAt: row.lockedAt } : {}),
		...(row.bridged ? { bridged: row.bridged } : {}),
	};
};

export const storedBridged = async (
	ctx: BaseContext,
	row: Pick<ThreadRow, "space" | "community">,
): Promise<Record<string, unknown> | undefined> => {
	const table = ctx.database.tables.records;

	const [stored] = await ctx.database.db
		.select({ value: table.value })
		.from(table)
		.where(
			and(
				eq(table.space, row.space),
				eq(table.author, row.community),
				eq(table.collection, COLLECTIONS.thread),
				eq(table.rkey, SELF),
			),
		)
		.limit(1);

	const bridged = stored?.value.bridged;

	return bridged && typeof bridged === "object" ? (bridged as Record<string, unknown>) : undefined;
};

export const messageExists = async (
	ctx: BaseContext,
	space: string,
	author: string,
	rkey: string,
): Promise<boolean> => {
	const table = ctx.database.tables.messages;

	const [row] = await ctx.database.db
		.select({ rkey: table.rkey })
		.from(table)
		.where(and(eq(table.space, space), eq(table.author, author), eq(table.rkey, rkey)))
		.limit(1);

	return row !== undefined;
};

export const requireAnchorIn = async (
	ctx: BaseContext,
	channel: string,
	anchor: { space: string; did: string; rkey: string },
): Promise<void> => {
	if (parseSpaceRef(anchor.space).authority !== parseSpaceRef(channel).authority) {
		throw invalidRequest("the anchor message belongs to another community");
	}

	if (!(await messageExists(ctx, anchor.space, anchor.did, anchor.rkey))) {
		throw new InvalidRequestError(
			`no message ${anchor.rkey} by ${anchor.did} in ${anchor.space}`,
			"MessageNotFound",
		);
	}

	if ((await messagePlace(ctx, anchor.space, anchor)) !== channel) {
		throw invalidRequest("the anchor message is not in that channel");
	}
};

export const announceThread = async (
	ctx: BaseContext,
	row: ThreadRow,
	event: "create" | "update",
	whenHidden: ThreadRecipe["whenHidden"] = "skip",
): Promise<void> => {
	ctx.announce.thread({
		community: row.community,
		space: row.space,
		event,
		whenHidden,
		bridges: true,
	});
};
