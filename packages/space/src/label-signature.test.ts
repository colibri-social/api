import { Secp256k1Keypair } from "@atproto/crypto";
import { expect, it } from "vitest";
import { labelSigningBytes, type SignedLabel, verifyLabelSignature } from "./label-signature.js";

const unsigned = {
	ver: 1,
	src: "did:plc:labeler",
	uri: "https://pds.example",
	val: "blocked-pds",
	neg: false,
	cts: "2026-12-23T00:00:00.000Z",
};

it("verifies a label and ignores fields outside the signature", async () => {
	const keypair = await Secp256k1Keypair.create();
	const sig = await keypair.sign(labelSigningBytes(unsigned));
	const wire = { ...unsigned, id: 7, sig } as SignedLabel;

	expect(await verifyLabelSignature(wire, keypair.did())).toBe(true);
	expect(await verifyLabelSignature({ ...wire, neg: true }, keypair.did())).toBe(false);

	const other = await Secp256k1Keypair.create();

	expect(await verifyLabelSignature(wire, other.did())).toBe(false);

	expect(await verifyLabelSignature({ ...wire, sig: new Uint8Array(3) }, keypair.did())).toBe(
		false,
	);
});
