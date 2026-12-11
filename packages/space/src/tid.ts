import { createHash } from "node:crypto";
import { TID } from "@atproto/common";

export const nextTid = (): string => {
	return TID.nextStr();
};

export const isTid = (value: string): boolean => {
	return TID.is(value);
};

export const tidAt = (createdAt: string, seed: string): string => {
	const digest = createHash("sha256").update(seed).digest();
	const micros = digest.readUInt16BE(0) % 1000;
	const clockid = digest.readUInt16BE(2) % 1024;

	return TID.fromTime(Date.parse(createdAt) * 1000 + micros, clockid).toString();
};

export const tidTime = (value: string): number | null => {
	return isTid(value) ? Math.floor(TID.fromStr(value).timestamp() / 1000) : null;
};

export const firstTidAt = (millis: number): string => {
	return TID.fromTime(millis * 1000, 0).toString();
};

export const tidPlus = (value: string, micros: number): string => {
	const tid = TID.fromStr(value);

	return TID.fromTime(tid.timestamp() + micros, tid.clockid()).toString();
};

export const tidWithTimeOf = (time: string, clock: string): string => {
	return TID.fromTime(TID.fromStr(time).timestamp(), TID.fromStr(clock).clockid()).toString();
};
