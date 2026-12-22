import { P256Keypair } from "@atproto/crypto";
import { describe, expect, it } from "vitest";
import { SpaceKey } from "./space-key.js";

const PRIVATE_KEY = "c88f01f510d9ac3f70a292daa2316de544e9aab8afe84049c62a9c57862d1433";
const PUBLIC_KEY = "03dad0b65394221cf9b051e1feca5787d098dfe637fc90b9ef945d0c3772581180";

const PEER_PUBLIC_KEY =
	"04d12dfb5289c8d4f81208b70270398c342296970a0bccb74c736fc7554494bf6356fbf3ca366cc23e8157854c13c58d6aac23f046ada30f8353e74f33039872ab";

const SHARED_SECRET = "d6840f6b42f6edafd13116e0e12565202fef8e9ece7dce03812464d04b9442de";

const hex = (value: string) => {
	return new Uint8Array(Buffer.from(value, "hex"));
};

const toHex = (value: Uint8Array) => {
	return Buffer.from(value).toString("hex");
};

describe("P-256 keys", () => {
	it("derives the public key and shared secret of RFC 5903", async () => {
		const keypair = await P256Keypair.import(PRIVATE_KEY);

		expect(toHex(keypair.publicKeyBytes())).toBe(PUBLIC_KEY);
		expect(toHex(keypair.ecdh(hex(PEER_PUBLIC_KEY)))).toBe(SHARED_SECRET);
	});

	it.each([
		["a point off the curve", `${PEER_PUBLIC_KEY.slice(0, -2)}aa`],
		["a hybrid key", `07${PEER_PUBLIC_KEY.slice(2)}`],
		["a key without a prefix", PEER_PUBLIC_KEY.slice(2)],
		["the point at infinity", "00"],
	])("rejects %s", async (_name, publicKey) => {
		const keypair = await P256Keypair.import(PRIVATE_KEY);

		expect(() => keypair.ecdh(hex(publicKey))).toThrow();
	});

	it.each([
		["zero", "00".repeat(32)],
		["above the curve order", "ff".repeat(32)],
		["too short", "01".repeat(31)],
	])("rejects a private key that is %s", async (_name, privateKey) => {
		await expect(P256Keypair.import(privateKey)).rejects.toThrow();
	});
});

describe("SpaceKey", () => {
	it("keeps its identity after an export", async () => {
		const key = await SpaceKey.generate();
		const restored = await SpaceKey.fromExported(await key.export());

		expect(restored.did).toBe(key.did);
	});
});
