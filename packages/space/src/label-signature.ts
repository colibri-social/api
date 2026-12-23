import { cborEncode } from "@atproto/common";
import { verifySignature } from "@atproto/crypto";

export type SignedLabel = {
	src: string;
	uri: string;
	cid?: string;
	val: string;
	neg?: boolean;
	cts: string;
	exp?: string;
	ver?: number;
	sig: Uint8Array;
};

const SIGNED_FIELDS = ["src", "uri", "cid", "val", "neg", "cts", "exp", "ver"] as const;

export const labelSigningBytes = (label: Omit<SignedLabel, "sig">): Uint8Array => {
	const present = SIGNED_FIELDS.filter((field) => label[field] !== undefined);

	return cborEncode(Object.fromEntries(present.map((field) => [field, label[field]])));
};

export const verifyLabelSignature = async (
	label: SignedLabel,
	signingKey: string,
): Promise<boolean> => {
	return verifySignature(signingKey, labelSigningBytes(label), label.sig).catch(() => false);
};
