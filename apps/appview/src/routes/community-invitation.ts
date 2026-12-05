import { InvalidRequestError } from "@atproto/xrpc-server";
import { generatePassword, has } from "@colibri-social/community";
import { asDatetime, asDid, type social } from "@colibri-social/lexicons";
import { and, eq } from "drizzle-orm";
import { announceInvitation } from "../announce.js";
import type { AppContext } from "../context.js";
import { forbidden, requireCommunity } from "./community-write-shared.js";

type InvitationView = social.colibri.beta.community.defs.InvitationView;

const invitationView = (row: {
	code: string;
	createdBy: string;
	active: boolean;
	createdAt: string;
	expiresAt: string | null;
	uses: number;
	maxUses: number | null;
	skipApproval: boolean;
}): InvitationView => {
	return {
		code: row.code,
		createdBy: asDid(row.createdBy),
		active: row.active,
		createdAt: asDatetime(row.createdAt),
		expiresAt: row.expiresAt ? asDatetime(row.expiresAt) : undefined,
		uses: row.uses,
		maxUses: row.maxUses ?? undefined,
		skipApproval: row.skipApproval,
	};
};

export const handleCreateInvitation = async (
	ctx: AppContext,
	callerDid: string,
	input: {
		community: string;
		maxUses?: number;
		expiresAt?: string;
		skipApproval?: boolean;
	},
): Promise<{ invitation: InvitationView }> => {
	await requireCommunity(ctx, input.community);

	const authz = await ctx.loader.authz(input.community, callerDid);

	if (!has(authz, "invitation.create")) throw forbidden("invitation.create");

	if (input.skipApproval && !has(authz, "approval.manage")) {
		throw forbidden("approval.manage");
	}

	const row = {
		code: generatePassword(10),
		community: input.community,
		createdBy: callerDid,
		active: true,
		uses: 0,
		maxUses: input.maxUses ?? null,
		createdAt: new Date().toISOString(),
		expiresAt: input.expiresAt ?? null,
		skipApproval: input.skipApproval ?? false,
	};

	await ctx.database.db.insert(ctx.database.tables.invitations).values(row);
	announceInvitation(ctx, "create", input.community, row.code);

	return { invitation: invitationView(row) };
};

export const handleDeleteInvitation = async (
	ctx: AppContext,
	callerDid: string,
	community: string,
	code: string,
): Promise<void> => {
	await requireCommunity(ctx, community);

	const authz = await ctx.loader.authz(community, callerDid);

	if (!has(authz, "invitation.delete")) throw forbidden("invitation.delete");

	const [existing] = await ctx.database.db
		.select()
		.from(ctx.database.tables.invitations)
		.where(
			and(
				eq(ctx.database.tables.invitations.code, code),
				eq(ctx.database.tables.invitations.community, community),
			),
		)
		.limit(1);

	if (!existing) {
		throw new InvalidRequestError("no invitation exists with that code", "InvitationNotFound");
	}

	await ctx.database.db
		.delete(ctx.database.tables.invitations)
		.where(eq(ctx.database.tables.invitations.code, code));

	announceInvitation(ctx, "delete", community, code);
};
