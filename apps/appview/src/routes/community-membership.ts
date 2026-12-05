import {
	CommunityCredentialError,
	has,
	type Membership,
	MembershipError,
} from "@colibri-social/community";
import { asDatetime, asRecordKey, type social } from "@colibri-social/lexicons";
import { announceApplication, memberEvent, memberGoneEvent } from "../announce.js";
import type { AppContext } from "../context.js";
import type { ActorViews } from "../views/actor.js";
import { forbidden, requireCommunity } from "./community-write-shared.js";
import { credentialsUnavailable, membershipErrorToXrpc } from "./failures.js";
import { seedReadCursorsOnJoin } from "./read-cursors.js";

type MemberView = social.colibri.beta.community.defs.MemberView;

export const handleJoinCommunity = async (
	ctx: AppContext,
	actors: ActorViews,
	membership: Membership,
	callerDid: string,
	community: string,
	invitation?: string,
): Promise<{ status: "joined" | "pending"; member?: MemberView }> => {
	try {
		const outcome = await membership.join(community, callerDid, invitation);

		if (outcome.status === "pending") return { status: "pending" };

		await seedReadCursorsOnJoin(ctx, community, callerDid);

		const member: MemberView = {
			actor: await actors.one(callerDid, { voiceIn: community }),
			roles: outcome.roles.map(asRecordKey),
			joinedAt: asDatetime(new Date().toISOString()),
			nickname: undefined,
		};

		return { status: "joined", member };
	} catch (error) {
		if (error instanceof MembershipError) throw membershipErrorToXrpc(error);
		if (error instanceof CommunityCredentialError) throw credentialsUnavailable(error);

		throw error;
	}
};

export const joinCommunityAndAnnounce = async (
	ctx: AppContext,
	actors: ActorViews,
	membership: Membership,
	callerDid: string,
	community: string,
	invitation?: string,
): Promise<{ status: "joined" | "pending"; member?: MemberView }> => {
	const body = await handleJoinCommunity(ctx, actors, membership, callerDid, community, invitation);

	if (body.member) {
		ctx.announce.toCommunity(community, memberEvent("join", community, body.member));
		ctx.announce.toUser(callerDid, memberEvent("join", community, body.member));
	} else {
		announceApplication(ctx, "create", community, callerDid);
	}

	return body;
};

export const handleLeaveCommunity = async (
	ctx: AppContext,
	membership: Membership,
	callerDid: string,
	community: string,
): Promise<void> => {
	await requireCommunity(ctx, community);

	try {
		await membership.leave(community, callerDid);
		ctx.announce.toCommunity(community, memberGoneEvent(community, callerDid));
	} catch (error) {
		if (error instanceof MembershipError) throw membershipErrorToXrpc(error);
		if (error instanceof CommunityCredentialError) throw credentialsUnavailable(error);

		throw error;
	}
};

export const handleSetMemberRoles = async (
	ctx: AppContext,
	actors: ActorViews,
	membership: Membership,
	callerDid: string,
	input: { community: string; subject: string; roles: string[] },
): Promise<{ member: MemberView }> => {
	await requireCommunity(ctx, input.community);

	const authz = await ctx.loader.authz(input.community, callerDid);

	if (!has(authz, "role.manage")) throw forbidden("role.manage");

	const targetBefore = await ctx.loader.authz(input.community, input.subject);
	let roles: string[];

	try {
		roles = await membership.setRoles(input.community, callerDid, input.subject, input.roles);
	} catch (error) {
		if (error instanceof MembershipError) throw membershipErrorToXrpc(error);
		if (error instanceof CommunityCredentialError) throw credentialsUnavailable(error);

		throw error;
	}

	const member: MemberView = {
		actor: await actors.one(input.subject, { voiceIn: input.community }),
		roles: roles.map(asRecordKey),
		joinedAt: asDatetime(targetBefore.member?.joinedAt ?? new Date().toISOString()),
		nickname: targetBefore.member?.nickname ?? undefined,
	};

	ctx.announce.toCommunity(input.community, memberEvent("update", input.community, member));

	return { member };
};

export const handleTransferOwnership = async (
	ctx: AppContext,
	actors: ActorViews,
	membership: Membership,
	callerDid: string,
	input: { community: string; subject: string },
): Promise<{ owner: MemberView; previousOwner: MemberView }> => {
	await requireCommunity(ctx, input.community);

	const [callerBefore, subjectBefore] = await Promise.all([
		ctx.loader.authz(input.community, callerDid),
		ctx.loader.authz(input.community, input.subject),
	]);

	let result: { owner: string[]; previousOwner: string[] };

	try {
		result = await membership.transferOwnership(input.community, callerDid, input.subject);
	} catch (error) {
		if (error instanceof MembershipError) throw membershipErrorToXrpc(error);
		if (error instanceof CommunityCredentialError) throw credentialsUnavailable(error);

		throw error;
	}

	const view = async (
		did: string,
		before: Awaited<ReturnType<typeof ctx.loader.authz>>,
		roles: string[],
	): Promise<MemberView> => {
		return {
			actor: await actors.one(did, { voiceIn: input.community }),
			roles: roles.map(asRecordKey),
			joinedAt: asDatetime(before.member?.joinedAt ?? new Date().toISOString()),
			nickname: before.member?.nickname ?? undefined,
		};
	};

	const owner = await view(input.subject, subjectBefore, result.owner);
	const previousOwner = await view(callerDid, callerBefore, result.previousOwner);

	ctx.announce.toCommunity(input.community, memberEvent("update", input.community, owner));

	if (callerBefore.member) {
		ctx.announce.toCommunity(
			input.community,
			memberEvent("update", input.community, previousOwner),
		);
	}

	return { owner, previousOwner };
};
