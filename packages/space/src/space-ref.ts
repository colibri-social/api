import {
	AtUri,
	type DidString,
	ensureValidDid,
	ensureValidNsid,
	ensureValidRecordKey,
	type NsidString,
	type RecordKeyString,
	SpaceRef,
} from "@atproto/syntax";
import { SpaceRefError } from "./errors.js";
import { RecentMap } from "./recent-map.js";

export type SpaceRefString = string;
export type SpaceRecordUri = string;

const asDid = (value: string): DidString => {
	ensureValidDid(value);

	return value as DidString;
};

const asNsid = (value: string): NsidString => {
	ensureValidNsid(value);

	return value as NsidString;
};

const asRecordKey = (value: string): RecordKeyString => {
	ensureValidRecordKey(value);

	return value as RecordKeyString;
};

export type ParsedSpaceRef = {
	authority: string;
	spaceType: string;
	skey: string;
	uri: SpaceRefString;
};

export type ParsedSpaceRecord = ParsedSpaceRef & {
	author: string;
	collection: string;
	rkey: string;
};

const PARSED_REFS_PER_GENERATION = 10_000;

const parsedRefs = new RecentMap<string, ParsedSpaceRef>(PARSED_REFS_PER_GENERATION);

export const spaceRef = (authority: string, spaceType: string, skey: string): SpaceRefString => {
	return new SpaceRef(asDid(authority), asNsid(spaceType), asRecordKey(skey)).toString();
};

export const parseSpaceRef = (value: string): ParsedSpaceRef => {
	const known = parsedRefs.get(value);

	if (known) return { ...known };

	let parsed: SpaceRef;

	try {
		parsed = SpaceRef.parse(value);
	} catch {
		throw new SpaceRefError(value);
	}

	const ref = {
		authority: parsed.spaceDid,
		spaceType: parsed.spaceType,
		skey: parsed.skey,
		uri: parsed.toString(),
	};

	parsedRefs.set(ref.uri, ref);

	return { ...ref };
};

export const tryParseSpaceRef = (value: string): ParsedSpaceRef | null => {
	try {
		return parseSpaceRef(value);
	} catch {
		return null;
	}
};

export const spaceRecordUri = (
	space: SpaceRefString,
	author: string,
	collection: string,
	rkey: string,
): SpaceRecordUri => {
	const { uri } = parseSpaceRef(space);

	return `${uri}/${asDid(author)}/${asNsid(collection)}/${asRecordKey(rkey)}`;
};

export const parseSpaceRecordUri = (value: string): ParsedSpaceRecord => {
	let uri: AtUri;
	let ref: SpaceRef;

	try {
		uri = new AtUri(value);
		ref = SpaceRef.for(value);
	} catch {
		throw new SpaceRefError(value);
	}

	if (!uri.authorDid || !uri.collection || !uri.rkey) throw new SpaceRefError(value);

	return {
		authority: ref.spaceDid,
		spaceType: ref.spaceType,
		skey: ref.skey,
		uri: ref.toString(),
		author: uri.authorDid,
		collection: uri.collection,
		rkey: uri.rkey,
	};
};

export const recordPath = (collection: string, rkey: string) => {
	return `${collection}/${rkey}`;
};

export type SpaceRecordPointer = { did: string; rkey: string };

export const tryParseSpaceRecordUri = (value: string): ParsedSpaceRecord | null => {
	try {
		return parseSpaceRecordUri(value);
	} catch {
		return null;
	}
};

export const sameSpaceRecordPointer = (
	space: SpaceRefString,
	collection: string,
	uri: string | undefined,
	fallback: SpaceRecordPointer | undefined,
): SpaceRecordPointer | null => {
	const parsed = uri ? tryParseSpaceRecordUri(uri) : null;
	const expected = tryParseSpaceRef(space);

	if (parsed && expected && parsed.uri === expected.uri && parsed.collection === collection) {
		return { did: parsed.author, rkey: parsed.rkey };
	}

	return fallback ? { did: fallback.did, rkey: fallback.rkey } : null;
};

export const trySpaceRecordUri = (
	space: SpaceRefString,
	author: string,
	collection: string,
	rkey: string,
): SpaceRecordUri | null => {
	try {
		return spaceRecordUri(space, author, collection, rkey);
	} catch {
		return null;
	}
};
