import { COLLECTIONS, SPACE_TYPES } from "@colibri-social/lexicons";
import {
	type ActorAuthz,
	type ChannelState,
	canAttach,
	canAttachInThread,
	canPost,
	canPostInThread,
	canReact,
	canReactInThread,
	canRead,
	canReadThread,
	has,
	isMember,
	type ThreadState,
} from "./authz.js";

export type AccessDecision = {
	authorized: boolean;
	reason: string;
	final: boolean;
};

export type CommunityVisibility = {
	profileIsPublic: boolean;
};

export type SpaceAccess = "read" | "write";

export type SpaceAccessInput = {
	spaceType: string;
	authz: ActorAuthz;
	visibility: CommunityVisibility;
	channel: ChannelState | null;
	thread?: ThreadState | null;
	access?: SpaceAccess | (string & {});
	collection?: string;
	attaching?: boolean;
};

const allow = (reason: string): AccessDecision => {
	return { authorized: true, reason, final: false };
};

const deny = (reason: string): AccessDecision => {
	return { authorized: false, reason, final: false };
};

const denyWrite = (authz: ActorAuthz, reason: string): AccessDecision => {
	return { authorized: false, reason, final: isMember(authz) };
};

export const decideSpaceAccess = (input: SpaceAccessInput): AccessDecision => {
	const { spaceType, authz, visibility, channel, thread, collection, access = "read" } = input;
	const attaching = input.attaching === true;

	if (authz.isOwner) return allow("the requester is the community itself");
	if (authz.isBanned) return deny("the requester is banned from this community");
	if (access !== "read" && access !== "write") return deny(`unrecognised access kind ${access}`);

	const writing = access === "write";
	const reacting = writing && collection === COLLECTIONS.reaction;

	switch (spaceType) {
		case SPACE_TYPES.communityProfile:
			if (writing) return deny("only the community writes to its profile space");
			if (visibility.profileIsPublic) return allow("the community profile is public");

			return isMember(authz)
				? allow("the requester is a member of a private community")
				: deny("this community's profile is not public");

		case SPACE_TYPES.communityConfiguration:
		case SPACE_TYPES.communityMembers:
			if (writing) return deny("only the community writes to this space");

			return isMember(authz)
				? allow("the requester is a member")
				: deny("the requester is not a member");

		case SPACE_TYPES.communityModeration:
			if (writing) return deny("only the community writes to the moderation log");
			if (!isMember(authz)) return deny("the requester is not a member");

			return has(authz, "moderation.viewLog")
				? allow("the requester may read the moderation log")
				: deny("the requester lacks moderation.viewLog");

		case SPACE_TYPES.channelVoice:
			if (!channel) return deny("no such channel in this community");

			if (reacting) {
				return canReact(authz, channel)
					? allow("the requester may react in this voice channel's chat")
					: denyWrite(authz, "the requester may not react in this voice channel's chat");
			}

			if (writing && attaching) {
				return canAttach(authz, channel)
					? allow("the requester may attach files in this voice channel's chat")
					: denyWrite(authz, "the requester may not attach files in this voice channel's chat");
			}

			if (writing) {
				return canPost(authz, channel)
					? allow("the requester may post in this voice channel's chat")
					: denyWrite(authz, "the requester may not post in this voice channel's chat");
			}

			return has(authz, "voice.chat", channel)
				? allow("the requester may read this voice channel's chat")
				: deny("this voice channel's chat is not visible to the requester");

		case SPACE_TYPES.channelText:
			if (!channel) return deny("no such channel in this community");

			if (reacting) {
				return canReact(authz, channel)
					? allow("the requester may react in this channel")
					: denyWrite(authz, "the requester may not react in this channel");
			}

			if (writing && attaching) {
				return canAttach(authz, channel)
					? allow("the requester may attach files in this channel")
					: denyWrite(authz, "the requester may not attach files in this channel");
			}

			if (writing) {
				return canPost(authz, channel)
					? allow("the requester may post in this channel")
					: denyWrite(authz, "the requester may not post in this channel");
			}

			return canRead(authz, channel)
				? allow("the requester may read this channel")
				: deny("this channel is not visible to the requester");

		case SPACE_TYPES.channelThread:
			if (!thread) return deny("no such thread in this community");
			if (!channel) return deny("this thread's channel no longer exists");

			if (reacting) {
				return canReactInThread(authz, channel, thread)
					? allow("the requester may react in this thread")
					: denyWrite(authz, "the requester may not react in this thread");
			}

			if (writing && attaching) {
				return canAttachInThread(authz, channel, thread)
					? allow("the requester may attach files in this thread")
					: denyWrite(authz, "the requester may not attach files in this thread");
			}

			if (writing) {
				return canPostInThread(authz, channel, thread)
					? allow("the requester may post in this thread")
					: denyWrite(authz, "the requester may not post in this thread");
			}

			return canReadThread(authz, channel, thread)
				? allow("the requester may read this thread")
				: deny("this thread is not visible to the requester");

		default:
			return deny(`unrecognised space type ${spaceType}`);
	}
};
