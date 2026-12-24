import {
	hkdfExpandSha256,
	hkdfExtractSha256,
	hmacSha256,
	P256Keypair,
	verifySignature,
} from "@atproto/crypto";
import { describe, expect, it } from "vitest";
import { SpaceKey } from "./space-key.js";

const PRIVATE_KEY = "c88f01f510d9ac3f70a292daa2316de544e9aab8afe84049c62a9c57862d1433";
const PUBLIC_KEY = "03dad0b65394221cf9b051e1feca5787d098dfe637fc90b9ef945d0c3772581180";

const PEER_PUBLIC_KEY =
	"04d12dfb5289c8d4f81208b70270398c342296970a0bccb74c736fc7554494bf6356fbf3ca366cc23e8157854c13c58d6aac23f046ada30f8353e74f33039872ab";

const SHARED_SECRET = "d6840f6b42f6edafd13116e0e12565202fef8e9ece7dce03812464d04b9442de";

const NOBLE_SIGNATURE =
	"8205889be558fc4c7b97487fc02a25a35ef36c643c7e35ffd4cda200bb8a134b65fc8b5b9140e40d19961c5e991fb361db66c448a2711af95158f1d2d263a390";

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

describe("P-256 signatures", () => {
	it("signs with 64 raw bytes that verify under the strict low-S rule", async () => {
		const keypair = await P256Keypair.import(PRIVATE_KEY);
		const message = new TextEncoder().encode("message");

		for (let round = 0; round < 32; round += 1) {
			const signature = await keypair.sign(message);

			expect(signature).toHaveLength(64);

			await expect(verifySignature(keypair.did(), message, signature)).resolves.toBe(true);
		}
	});

	it("accepts a signature made by the noble library", async () => {
		const keypair = await P256Keypair.import(PRIVATE_KEY);
		const message = new TextEncoder().encode("message");

		await expect(verifySignature(keypair.did(), message, hex(NOBLE_SIGNATURE))).resolves.toBe(true);
	});

	it("rejects a signature over another message", async () => {
		const keypair = await P256Keypair.import(PRIVATE_KEY);
		const signature = await keypair.sign(new TextEncoder().encode("message"));
		const other = new TextEncoder().encode("another message");

		await expect(verifySignature(keypair.did(), other, signature)).resolves.toBe(false);
	});
});

describe("HMAC and HKDF with SHA-256", () => {
	it("matches RFC 4231", () => {
		const data = new TextEncoder().encode("Hi There");

		expect(toHex(hmacSha256(hex("0b".repeat(20)), data))).toBe(
			"b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
		);
	});

	it.each([
		{
			name: "with a salt and info",
			salt: "000102030405060708090a0b0c",
			info: "f0f1f2f3f4f5f6f7f8f9",
			prk: "077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5",
			okm: "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
		},
		{
			name: "without a salt and info",
			salt: "",
			info: "",
			prk: "19ef24a32c717b167f33a91d6f648bdf96596776afdb6377ac434c1c293ccb04",
			okm: "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8",
		},
	])("matches RFC 5869 $name", ({ salt, info, prk, okm }) => {
		const extracted = hkdfExtractSha256(hex(salt), hex("0b".repeat(22)));

		expect(toHex(extracted)).toBe(prk);
		expect(toHex(hkdfExpandSha256(extracted, hex(info), 42))).toBe(okm);
	});
});

describe("SpaceKey", () => {
	it("keeps its identity after an export", async () => {
		const key = await SpaceKey.generate();
		const restored = await SpaceKey.fromExported(await key.export());

		expect(restored.did).toBe(key.did);
	});
});
