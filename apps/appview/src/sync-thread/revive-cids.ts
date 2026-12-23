import { decodeCid, isCid } from "@atproto/lex-data";

export const reviveCids = <T>(value: T): T => {
	const revive = (entry: unknown): unknown => {
		if (entry instanceof Uint8Array) return entry;
		if (isCid(entry)) return decodeCid(entry.bytes);
		if (Array.isArray(entry)) return entry.map(revive);
		if (entry === null || typeof entry !== "object") return entry;

		return Object.fromEntries(Object.entries(entry).map(([key, item]) => [key, revive(item)]));
	};

	return revive(value) as T;
};
