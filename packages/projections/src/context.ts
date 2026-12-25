import type { Queryable, Schema } from "@colibri-social/appview-db";
import { CHANNEL_SPACE_TYPES, COMMUNITY_SPACE_TYPES, SPACE_TYPES } from "@colibri-social/lexicons";
import { tryParseSpaceRef } from "@colibri-social/space";
import type { BurstHit, BurstLimits } from "./burst.js";
import type { StoredEntry } from "./stored.js";

export type SpaceContext = {
	uri: string;
	authority: string;
	spaceType: string;
	skey: string;
	community: string | null;
};

export type RecordRef = {
	space: SpaceContext;
	author: string;
	collection: string;
	rkey: string;
	cid: string;
	rev?: string;
};

export type AuthzChange = {
	community: string;
	collection: string;
};

export type AdmissionNeed = "attach";

export type AdmissionRefusal = {
	reason: string;
	final: boolean;
	lockedAt?: string;
};

export type Admit = (
	db: Queryable,
	ref: RecordRef,
	needs: readonly AdmissionNeed[],
) => Promise<AdmissionRefusal | null>;

export type ProjectionDeps = {
	db: Queryable;
	tables: Schema;
	now: () => string;
	admit?: Admit;
	admittedBefore?: (ref: RecordRef) => boolean;
	onSkipped?: (ref: RecordRef, reason: string) => void;
	burstLimits?: BurstLimits;
	onRateLimited?: (ref: RecordRef, hit: BurstHit) => void;
	onAuthzChanged?: (change: AuthzChange) => void;
	stored?: StoredEntry | null;
};

const COMMUNITY_SPACES: readonly string[] = [
	...COMMUNITY_SPACE_TYPES,
	...CHANNEL_SPACE_TYPES,
	SPACE_TYPES.channelThread,
];

export const isCommunitySpaceType = (spaceType: string): boolean => {
	return COMMUNITY_SPACES.includes(spaceType);
};

export const spaceContextFor = (uri: string): SpaceContext | null => {
	const parsed = tryParseSpaceRef(uri);

	if (!parsed) return null;

	return {
		uri: parsed.uri,
		authority: parsed.authority,
		spaceType: parsed.spaceType,
		skey: parsed.skey,
		community: isCommunitySpaceType(parsed.spaceType) ? parsed.authority : null,
	};
};

export const isChannelSpace = (space: SpaceContext): boolean => {
	return (
		space.spaceType === SPACE_TYPES.channelText || space.spaceType === SPACE_TYPES.channelVoice
	);
};

export const isThreadSpace = (space: SpaceContext): boolean => {
	return space.spaceType === SPACE_TYPES.channelThread;
};

export const isPersonalSpace = (space: SpaceContext): boolean => {
	return space.spaceType === SPACE_TYPES.actorPreferences;
};
