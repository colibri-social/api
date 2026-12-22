import { COLLECTIONS, SPACE_TYPES, spaceTypeOf } from "@colibri-social/lexicons";
import {
	type SpaceRecordPointer,
	sameSpaceRecordPointer,
	trySpaceRecordUri,
	XrpcError,
} from "@colibri-social/space";
import type { BlobRef } from "../writes.js";
import { BridgeError } from "./types.js";

export const IMPORT_BATCH_SIZE = 50;
export const REKEY_OFFSETS_MICROS = [0, 1, 33, 1_057, 33_825, 1_082_401];

export const notLinked = (): BridgeError => {
	return new BridgeError(
		"channelNotLinked",
		"that channel is neither linked nor open to this registration",
	);
};

export const messagePointer = (
	space: string,
	uri: string | undefined,
	ref: SpaceRecordPointer | undefined,
): SpaceRecordPointer | null => {
	return sameSpaceRecordPointer(space, COLLECTIONS.message, uri, ref);
};

export const messageUri = (space: string, pointer: SpaceRecordPointer): string | null => {
	return trySpaceRecordUri(space, pointer.did, COLLECTIONS.message, pointer.rkey);
};

export const pointerOf = (value: unknown): SpaceRecordPointer | undefined => {
	const ref = value as Partial<SpaceRecordPointer> | null | undefined;

	return typeof ref?.did === "string" && typeof ref.rkey === "string"
		? { did: ref.did, rkey: ref.rkey }
		: undefined;
};

export const replyFields = (
	space: string,
	parentUri: string | undefined,
	parent: SpaceRecordPointer | undefined,
): { parent?: SpaceRecordPointer; parentUri?: string } => {
	const pointer = messagePointer(space, parentUri, parent);

	if (!pointer) return {};

	const uri = messageUri(space, pointer);

	return { parent: pointer, ...(uri ? { parentUri: uri } : {}) };
};

export const refusedBatch = (error: unknown): boolean => {
	return (
		error instanceof XrpcError && !error.isRateLimited && error.status >= 400 && error.status < 500
	);
};

export const refusedKey = (error: unknown): boolean => {
	return error instanceof XrpcError && error.isRecordKeyRefused;
};

export const isMissing = (error: unknown, blob: BlobRef): boolean => {
	return error instanceof XrpcError && error.missingBlob === blob.ref.$link;
};

const isMessageSpace = (space: string): boolean => {
	const type = spaceTypeOf(space);

	return (
		type === SPACE_TYPES.channelText ||
		type === SPACE_TYPES.channelVoice ||
		type === SPACE_TYPES.channelThread
	);
};

export const requireChannels = (known: Set<string>, channels: readonly string[]) => {
	for (const channel of channels) {
		if (!known.has(channel) || !isMessageSpace(channel)) {
			throw new BridgeError("channelNotFound", `the community has no message channel ${channel}`);
		}
	}
};
