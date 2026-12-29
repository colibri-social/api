import { mkdtemp, readdir, rm, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cidForRawBytes } from "@atproto/lex-data";
import type { SpaceClient, SpaceHostResolver } from "@colibri-social/space";
import { XrpcError } from "@colibri-social/space";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlobCache } from "./cache.js";
import { DiskVariantCache } from "./disk-cache.js";
import { DiskOriginalCache } from "./disk-originals.js";
import { BlobNotFoundError, BlobUpstreamError } from "./errors.js";
import { BlobService, type PolyfillBlobSource } from "./service.js";

const DID = "did:plc:7fkdlwjqmzcuvvpjbztkyyyy";
const HOST = "https://pds.test";

const SPACE =
	"at://did:plc:2hnjxkqm6bpuvvpjbztkxxxx/social.colibri.beta.channel.text/3lkabcdefgh2k";

const pngBytes = () => {
	return sharp({ create: { width: 40, height: 20, channels: 3, background: { r: 9, g: 8, b: 7 } } })
		.png()
		.toBuffer();
};

const staticHosts = (host = HOST): SpaceHostResolver => {
	return {
		hostFor: async () => host,
	};
};

type FakeFetch = {
	fetch: typeof globalThis.fetch;
	callCount: () => number;
};

const fakeFetch = (respond: () => Response): FakeFetch => {
	let calls = 0;

	const fetchImpl = async (): Promise<Response> => {
		calls += 1;

		return respond();
	};

	return { fetch: fetchImpl, callCount: () => calls };
};

type FakeSpaceClient = {
	client: SpaceClient;
	callCount: () => number;
};

const fakeSpaceClient = (respond: () => Response | Promise<Response>): FakeSpaceClient => {
	let calls = 0;

	const client = {
		getBlob: async () => {
			calls += 1;

			return respond();
		},
	};

	return { client: client as unknown as SpaceClient, callCount: () => calls };
};

const SPACE_B =
	"at://did:plc:2hnjxkqm6bpuvvpjbztkxxxx/social.colibri.beta.channel.text/3lkbbbbbbbbbb";

const chunkedResponse = (source: Uint8Array, chunkSize = 16): Response => {
	let offset = 0;

	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (offset >= source.byteLength) {
				controller.close();

				return;
			}

			controller.enqueue(source.slice(offset, offset + chunkSize));
			offset += chunkSize;
		},
	});

	return new Response(body, { headers: { "content-length": String(source.byteLength) } });
};

const drain = async (stream: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> => {
	const chunks: Uint8Array[] = [];

	for await (const chunk of stream) chunks.push(chunk);

	return chunks;
};

const joined = (chunks: Uint8Array[]): Uint8Array => {
	const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
	let offset = 0;

	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}

	return out;
};

describe("BlobService", () => {
	let bytes: Uint8Array;
	let cid: string;

	beforeEach(async () => {
		bytes = new Uint8Array(await pngBytes());
		cid = (await cidForRawBytes(bytes)).toString();
	});

	it("fetches a public blob and verifies its CID", async () => {
		const { fetch } = fakeFetch(() => new Response(bytes));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
		});

		const result = await service.fetch({ did: DID, cid });

		expect(result.status).toBe("ok");

		if (result.status === "ok") {
			expect(result.mimeType).toBe("image/png");
			expect(result.bytes).toEqual(bytes);
			expect(result.totalSize).toBe(bytes.byteLength);
		}
	});

	it("fetches a permissioned blob through the space client when a space is given", async () => {
		const { client, callCount } = fakeSpaceClient(() => new Response(bytes));
		const service = new BlobService({ spaceClient: client, hosts: staticHosts() });

		const result = await service.fetch({ did: DID, cid, space: SPACE });

		expect(result.status).toBe("ok");
		expect(callCount()).toBe(1);
	});

	it("rejects bytes that do not match the requested CID", async () => {
		const tampered = new Uint8Array(bytes);

		tampered[0] = (tampered[0] ?? 0) ^ 0xff;

		const { fetch } = fakeFetch(() => new Response(tampered));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
		});

		await expect(service.fetch({ did: DID, cid })).rejects.toMatchObject({
			name: "BlobRejectedError",
			reason: "cidMismatch",
		});
	});

	it("surfaces a 404 upstream as BlobNotFoundError", async () => {
		const { fetch } = fakeFetch(() => new Response(null, { status: 404 }));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
		});

		await expect(service.fetch({ did: DID, cid })).rejects.toBeInstanceOf(BlobNotFoundError);
	});

	it("surfaces an XRPC 400 BlobNotFound upstream as BlobNotFoundError", async () => {
		const { fetch } = fakeFetch(() =>
			Response.json({ error: "BlobNotFound", message: "Blob not found" }, { status: 400 }),
		);

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
		});

		await expect(service.fetch({ did: DID, cid })).rejects.toBeInstanceOf(BlobNotFoundError);
	});

	it("surfaces an XRPC 400 InvalidRequest 'Blob not found' upstream as BlobNotFoundError", async () => {
		const { fetch } = fakeFetch(() =>
			Response.json({ error: "InvalidRequest", message: "Blob not found" }, { status: 400 }),
		);

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
		});

		await expect(service.fetch({ did: DID, cid })).rejects.toBeInstanceOf(BlobNotFoundError);
	});

	it("keeps any other upstream 400 a BlobUpstreamError", async () => {
		const { fetch } = fakeFetch(() =>
			Response.json({ error: "InvalidRequest", message: "bad cid" }, { status: 400 }),
		);

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
		});

		await expect(service.fetch({ did: DID, cid })).rejects.toBeInstanceOf(BlobUpstreamError);
	});

	it("surfaces an upstream 500 as BlobUpstreamError", async () => {
		const { fetch } = fakeFetch(() => new Response(null, { status: 500 }));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
		});

		await expect(service.fetch({ did: DID, cid })).rejects.toBeInstanceOf(BlobUpstreamError);
	});

	it("maps a not-found XrpcError from the space client to BlobNotFoundError", async () => {
		const client = {
			getBlob: async () => {
				throw new XrpcError(404, "BlobNotFound", "no such blob", "com.atproto.space.getBlob");
			},
		};

		const service = new BlobService({
			spaceClient: client as unknown as SpaceClient,
			hosts: staticHosts(),
		});

		await expect(service.fetch({ did: DID, cid, space: SPACE })).rejects.toBeInstanceOf(
			BlobNotFoundError,
		);
	});

	describe("when the author's host no longer serves the account", () => {
		const NEW_HOST = "https://new-pds.test";

		const movedService = (currentHost: string) => {
			const asked: string[] = [];

			const client = {
				getBlob: async (_space: string, host: string) => {
					asked.push(host);

					if (host === NEW_HOST) return new Response(bytes);

					throw new XrpcError(
						400,
						"RepoDeactivated",
						"Repo has been deactivated",
						"com.atproto.space.getBlob",
					);
				},
			};

			const service = new BlobService({
				spaceClient: client as unknown as SpaceClient,
				hosts: { ...staticHosts(), refresh: async () => currentHost },
			});

			return { service, asked };
		};

		it("fetches the blob from the host the account moved to", async () => {
			const { service, asked } = movedService(NEW_HOST);
			const result = await service.fetch({ did: DID, cid, space: SPACE });

			expect(result.status).not.toBe("rangeNotSatisfiable");
			expect(asked).toEqual([HOST, NEW_HOST]);
		});

		it("asks only once when the account hasn't moved", async () => {
			const { service, asked } = movedService(HOST);

			await expect(service.fetch({ did: DID, cid, space: SPACE })).rejects.toBeInstanceOf(
				BlobUpstreamError,
			);

			expect(asked).toEqual([HOST]);
		});
	});

	it("caches the original blob so a second fetch does not hit the network again", async () => {
		const { fetch, callCount } = fakeFetch(() => new Response(bytes));
		const cache = new BlobCache();

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
			cache,
		});

		await service.fetch({ did: DID, cid });
		await service.fetch({ did: DID, cid });

		expect(callCount()).toBe(1);
	});

	it("renders a variant from the cached original without a second upstream fetch", async () => {
		const { fetch, callCount } = fakeFetch(() => new Response(bytes));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
		});

		const full = await service.fetch({ did: DID, cid, variant: "full" });
		const thumb = await service.fetch({ did: DID, cid, variant: "thumbnail" });

		expect(callCount()).toBe(1);
		expect(full.status).toBe("ok");
		expect(thumb.status).toBe("ok");

		if (full.status === "ok" && thumb.status === "ok") {
			expect(thumb.mimeType).toBe("image/webp");
			expect(thumb.bytes).not.toEqual(full.bytes);
		}
	});

	it("applies a range to the resolved bytes", async () => {
		const { fetch } = fakeFetch(() => new Response(bytes));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
		});

		const result = await service.fetch({ did: DID, cid, range: "bytes=0-9" });

		expect(result.status).toBe("ok");

		if (result.status === "ok") {
			expect(result.range).toEqual({ start: 0, end: 9 });
			expect(result.bytes).toEqual(bytes.subarray(0, 10));
		}
	});

	it("reports an unsatisfiable range instead of throwing", async () => {
		const { fetch } = fakeFetch(() => new Response(bytes));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
		});

		const result = await service.fetch({
			did: DID,
			cid,
			range: `bytes=${bytes.byteLength + 100}-`,
		});

		expect(result).toEqual({ status: "rangeNotSatisfiable", totalSize: bytes.byteLength });
	});

	it("streams a full blob above the cache entry cap without caching it", async () => {
		const { fetch, callCount } = fakeFetch(() => chunkedResponse(bytes));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
			cache: new BlobCache({ maxEntryBytes: 32 }),
		});

		const result = await service.fetch({ did: DID, cid });

		expect(result.status).toBe("stream");

		if (result.status !== "stream") return;

		expect(result.mimeType).toBe("image/png");
		expect(result.length).toBe(bytes.byteLength);
		expect(joined(await drain(result.stream))).toEqual(bytes);

		const again = await service.fetch({ did: DID, cid });

		if (again.status === "stream") await drain(again.stream);

		expect(callCount()).toBe(2);
	});

	it("aborts a streamed blob whose bytes do not match the CID before the last chunk", async () => {
		const tampered = new Uint8Array(bytes);
		const last = tampered.byteLength - 1;

		tampered[last] = (tampered[last] ?? 0) ^ 0xff;

		const { fetch } = fakeFetch(() => chunkedResponse(tampered));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
			cache: new BlobCache({ maxEntryBytes: 32 }),
		});

		const result = await service.fetch({ did: DID, cid });

		expect(result.status).toBe("stream");

		if (result.status !== "stream") return;

		const received: Uint8Array[] = [];

		await expect(
			(async () => {
				for await (const chunk of result.stream) received.push(chunk);
			})(),
		).rejects.toMatchObject({ name: "BlobRejectedError", reason: "cidMismatch" });

		expect(joined(received).byteLength).toBeLessThan(tampered.byteLength);
	});

	it("serves a range from a streamed blob", async () => {
		const { fetch } = fakeFetch(() => chunkedResponse(bytes));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
			cache: new BlobCache({ maxEntryBytes: 32 }),
		});

		const result = await service.fetch({ did: DID, cid, range: "bytes=5-40" });

		expect(result.status).toBe("stream");

		if (result.status !== "stream") return;

		expect(result.range).toEqual({ start: 5, end: 40 });
		expect(result.length).toBe(36);
		expect(result.totalSize).toBe(bytes.byteLength);
		expect(joined(await drain(result.stream))).toEqual(bytes.subarray(5, 41));
	});

	it("reports an unsatisfiable range on a streamed blob", async () => {
		const { fetch } = fakeFetch(() => chunkedResponse(bytes));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
			cache: new BlobCache({ maxEntryBytes: 32 }),
		});

		const result = await service.fetch({ did: DID, cid, range: `bytes=${bytes.byteLength}-` });

		expect(result).toEqual({ status: "rangeNotSatisfiable", totalSize: bytes.byteLength });
	});

	it("renders a variant from a blob above the cache entry cap", async () => {
		const { fetch } = fakeFetch(() => chunkedResponse(bytes));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
			cache: new BlobCache({ maxEntryBytes: 32 }),
		});

		const thumb = await service.fetch({ did: DID, cid, variant: "thumbnail" });

		expect(thumb.status).toBe("ok");
	});

	it("rejects a blob whose declared size is above the limit", async () => {
		const { fetch } = fakeFetch(() => chunkedResponse(bytes));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
			maxBlobBytes: 32,
		});

		await expect(service.fetch({ did: DID, cid })).rejects.toMatchObject({
			name: "BlobRejectedError",
			reason: "tooLarge",
		});
	});

	it("reports where each request's bytes came from", async () => {
		const { fetch } = fakeFetch(() => new Response(bytes));
		const sources: string[] = [];

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
			onSource: (source, variant) => sources.push(`${source} ${variant}`),
		});

		await service.fetch({ did: DID, cid });
		await service.fetch({ did: DID, cid });
		await service.fetch({ did: DID, cid, variant: "thumbnail" });
		await service.fetch({ did: DID, cid, variant: "thumbnail" });

		expect(sources).toEqual([
			"upstream full",
			"memory full",
			"memory thumbnail",
			"memory thumbnail",
		]);
	});

	it("reports requests that joined another request's fetch as shared", async () => {
		let release: () => void = () => {
			return undefined;
		};

		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});

		const { client } = fakeSpaceClient(async () => {
			await gate;

			return new Response(bytes);
		});

		const sources: string[] = [];

		const service = new BlobService({
			spaceClient: client,
			hosts: staticHosts(),
			onSource: (source) => sources.push(source),
		});

		const first = service.fetch({ did: DID, cid, space: SPACE });
		const second = service.fetch({ did: DID, cid, space: SPACE });

		release();
		await Promise.all([first, second]);

		expect(sources).toEqual(["upstream", "shared"]);
	});

	it("coalesces concurrent fetches of one blob into one upstream request", async () => {
		let release: () => void = () => {
			return undefined;
		};

		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});

		const { client, callCount } = fakeSpaceClient(async () => {
			await gate;

			return new Response(bytes);
		});

		const service = new BlobService({ spaceClient: client, hosts: staticHosts() });

		const first = service.fetch({ did: DID, cid, space: SPACE });
		const second = service.fetch({ did: DID, cid, space: SPACE });
		const thumb = service.fetch({ did: DID, cid, space: SPACE, variant: "thumbnail" });

		release();

		const results = await Promise.all([first, second, thumb]);

		expect(results.map((result) => result.status)).toEqual(["ok", "ok", "ok"]);
		expect(callCount()).toBe(1);
	});

	it("never serves a cached blob across spaces without asking upstream", async () => {
		const { client, callCount } = fakeSpaceClient(() => new Response(bytes));
		const service = new BlobService({ spaceClient: client, hosts: staticHosts() });

		await service.fetch({ did: DID, cid, space: SPACE });
		await service.fetch({ did: DID, cid, space: SPACE });
		await service.fetch({ did: DID, cid, space: SPACE_B });

		expect(callCount()).toBe(2);
	});

	it("serves bytes outside the media allowlist as a download", async () => {
		const html = new TextEncoder().encode("<!doctype html><html><body>hi</body></html>");
		const htmlCid = (await cidForRawBytes(html)).toString();
		const { fetch } = fakeFetch(() => new Response(html));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
		});

		const result = await service.fetch({ did: DID, cid: htmlCid });

		expect(result).toMatchObject({ status: "ok", mimeType: "application/octet-stream" });

		await expect(
			service.fetch({ did: DID, cid: htmlCid, variant: "thumbnail" }),
		).rejects.toMatchObject({ name: "BlobRejectedError", reason: "mimeNotAllowed" });
	});

	it("streams a large non-media blob as a download", async () => {
		const blob = new Uint8Array(200).fill(7);
		const blobCid = (await cidForRawBytes(blob)).toString();
		const { fetch } = fakeFetch(() => chunkedResponse(blob));

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			fetch,
			cache: new BlobCache({ maxEntryBytes: 32 }),
		});

		const result = await service.fetch({ did: DID, cid: blobCid });

		expect(result).toMatchObject({ status: "stream", mimeType: "application/octet-stream" });

		if (result.status === "stream") expect(joined(await drain(result.stream))).toEqual(blob);
	});
});

describe("BlobService variants", () => {
	let bytes: Uint8Array;
	let cid: string;
	let directory: string;

	beforeEach(async () => {
		bytes = new Uint8Array(
			await sharp({
				create: { width: 2000, height: 1000, channels: 3, background: { r: 9, g: 8, b: 7 } },
			})
				.png()
				.toBuffer(),
		);

		cid = (await cidForRawBytes(bytes)).toString();
		directory = await mkdtemp(join(tmpdir(), "colibri-variants-"));
	});

	afterEach(async () => {
		await rm(directory, { recursive: true, force: true });
	});

	it("serves a variant from disk after a restart without fetching the original", async () => {
		const first = fakeSpaceClient(() => new Response(bytes));

		const before = new BlobService({
			spaceClient: first.client,
			hosts: staticHosts(),
			disk: new DiskVariantCache({ directory }),
		});

		const rendered = await before.fetch({ did: DID, cid, space: SPACE, variant: "timeline" });

		await new Promise((resolve) => setTimeout(resolve, 50));

		const second = fakeSpaceClient(() => new Response(bytes));

		const after = new BlobService({
			spaceClient: second.client,
			hosts: staticHosts(),
			disk: new DiskVariantCache({ directory }),
		});

		const served = await after.fetch({ did: DID, cid, space: SPACE, variant: "timeline" });

		expect(second.callCount()).toBe(0);
		expect(served.status).toBe("ok");
		expect(rendered.status).toBe("ok");

		if (served.status === "ok" && rendered.status === "ok") {
			expect(served.mimeType).toBe("image/webp");
			expect(Buffer.from(served.bytes).equals(Buffer.from(rendered.bytes))).toBe(true);
		}
	});

	it("renders each variant once for concurrent requests", async () => {
		const { client, callCount } = fakeSpaceClient(() => new Response(bytes));
		const service = new BlobService({ spaceClient: client, hosts: staticHosts() });

		const results = await Promise.all(
			Array.from({ length: 4 }, () =>
				service.fetch({ did: DID, cid, space: SPACE, variant: "timeline" }),
			),
		);

		expect(callCount()).toBe(1);
		expect(results.every((result) => result.status === "ok")).toBe(true);
	});
});

describe("BlobService polyfill source", () => {
	let bytes: Uint8Array;
	let cid: string;

	beforeEach(async () => {
		bytes = new Uint8Array(await pngBytes());
		cid = (await cidForRawBytes(bytes)).toString();
	});

	const heldSource = (stored: () => Uint8Array | null) => {
		const opened: string[] = [];

		const source: PolyfillBlobSource = {
			open: async (did, blobCid) => {
				opened.push(`${did} ${blobCid}`);

				const held = stored();

				if (!held) {
					return null;
				}

				return {
					stream: (async function* () {
						yield held.subarray(0, 10);
						yield held.subarray(10);
					})(),
					size: held.byteLength,
				};
			},
		};

		return { source, opened };
	};

	it("serves a held blob from the bucket without asking the author's host", async () => {
		const { client, callCount } = fakeSpaceClient(() => new Response(null, { status: 500 }));
		const { source, opened } = heldSource(() => bytes);

		const service = new BlobService({
			spaceClient: client,
			hosts: staticHosts(),
			polyfill: source,
		});

		const result = await service.fetch({ did: DID, cid, space: SPACE });

		expect(opened).toEqual([`${DID} ${cid}`]);
		expect(callCount()).toBe(0);
		expect(result.status).toBe("ok");

		if (result.status === "ok") {
			expect(result.mimeType).toBe("image/png");
			expect(result.bytes).toEqual(bytes);
		}
	});

	it("applies a range and renders variants from a held blob", async () => {
		const { source } = heldSource(() => bytes);

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			polyfill: source,
		});

		const ranged = await service.fetch({ did: DID, cid, space: SPACE, range: "bytes=0-9" });
		const thumbnail = await service.fetch({ did: DID, cid, space: SPACE, variant: "thumbnail" });

		expect(ranged.status === "ok" && ranged.bytes).toEqual(bytes.subarray(0, 10));
		expect(ranged.status === "ok" && ranged.range).toEqual({ start: 0, end: 9 });
		expect(thumbnail.status === "ok" && thumbnail.mimeType).toBe("image/webp");
	});

	it("rejects held bytes that do not match the CID", async () => {
		const tampered = new Uint8Array(bytes);

		tampered[0] = (tampered[0] ?? 0) ^ 0xff;

		const { source } = heldSource(() => tampered);

		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			polyfill: source,
		});

		await expect(service.fetch({ did: DID, cid, space: SPACE })).rejects.toMatchObject({
			name: "BlobRejectedError",
			reason: "cidMismatch",
		});
	});

	it("falls back to the author's host when the bucket holds nothing", async () => {
		const { client, callCount } = fakeSpaceClient(() => new Response(bytes));
		const { source } = heldSource(() => null);

		const service = new BlobService({
			spaceClient: client,
			hosts: staticHosts(),
			polyfill: source,
		});

		const result = await service.fetch({ did: DID, cid, space: SPACE });

		expect(callCount()).toBe(1);
		expect(result.status).toBe("ok");
	});

	it("skips the author's host when the polyfill hosts the author's repo", async () => {
		const { client, callCount } = fakeSpaceClient(() => new Response(bytes));
		const { source } = heldSource(() => null);
		const asked: string[] = [];

		const service = new BlobService({
			spaceClient: client,
			hosts: staticHosts(),
			polyfill: {
				...source,
				hosts: async (did, space) => {
					asked.push(`${did} ${space}`);

					return true;
				},
			},
		});

		await expect(service.fetch({ did: DID, cid, space: SPACE })).rejects.toBeInstanceOf(
			BlobNotFoundError,
		);

		expect(asked).toEqual([`${DID} ${SPACE}`]);
		expect(callCount()).toBe(0);
	});

	it("reports a failing bucket as an upstream error", async () => {
		const service = new BlobService({
			spaceClient: {} as unknown as SpaceClient,
			hosts: staticHosts(),
			polyfill: {
				open: async () => {
					throw new Error("bucket offline");
				},
			},
		});

		await expect(service.fetch({ did: DID, cid, space: SPACE })).rejects.toBeInstanceOf(
			BlobUpstreamError,
		);
	});
});

describe("BlobService disk originals", () => {
	let bytes: Uint8Array;
	let cid: string;
	let directory: string;

	const service = (
		respond: () => Response | Promise<Response>,
		originals = new DiskOriginalCache({ directory }),
	) => {
		const upstream = fakeSpaceClient(respond);

		return {
			originals,
			callCount: upstream.callCount,
			blobs: new BlobService({
				spaceClient: upstream.client,
				hosts: staticHosts(),
				cache: new BlobCache({ maxEntryBytes: 32 }),
				originals,
			}),
		};
	};

	const files = async (): Promise<string[]> => {
		const prefixes = await readdir(directory).catch(() => []);

		const nested = await Promise.all(
			prefixes.map((prefix) => readdir(join(directory, prefix)).catch(() => [])),
		);

		return nested.flat();
	};

	beforeEach(async () => {
		bytes = new Uint8Array(await pngBytes());
		cid = (await cidForRawBytes(bytes)).toString();
		directory = await mkdtemp(join(tmpdir(), "colibri-originals-"));
	});

	afterEach(async () => {
		await rm(directory, { recursive: true, force: true });
	});

	it("fills the disk on a cold fetch and serves ranges from it afterwards", async () => {
		const first = service(() => chunkedResponse(bytes));
		const cold = await first.blobs.fetch({ did: DID, cid, space: SPACE });

		expect(cold.status).toBe("stream");

		if (cold.status !== "stream") return;

		expect(joined(await drain(cold.stream))).toEqual(bytes);
		expect(first.originals.stats.files).toBe(1);

		const ranged = await first.blobs.fetch({ did: DID, cid, space: SPACE, range: "bytes=5-40" });

		expect(first.callCount()).toBe(1);

		expect(ranged).toMatchObject({
			status: "stream",
			mimeType: "image/png",
			totalSize: bytes.byteLength,
			length: 36,
			range: { start: 5, end: 40 },
		});

		if (ranged.status === "stream") {
			expect(joined(await drain(ranged.stream))).toEqual(bytes.subarray(5, 41));
		}

		const restarted = service(() => chunkedResponse(bytes));
		const warm = await restarted.blobs.fetch({ did: DID, cid, space: SPACE });

		expect(restarted.callCount()).toBe(0);

		if (warm.status === "stream") expect(joined(await drain(warm.stream))).toEqual(bytes);

		const unsatisfiable = await restarted.blobs.fetch({
			did: DID,
			cid,
			space: SPACE,
			range: `bytes=${bytes.byteLength}-`,
		});

		expect(unsatisfiable).toEqual({ status: "rangeNotSatisfiable", totalSize: bytes.byteLength });
	});

	it("keeps disk entries apart per space", async () => {
		const upstream = service(() => chunkedResponse(bytes));
		const first = await upstream.blobs.fetch({ did: DID, cid, space: SPACE });

		if (first.status === "stream") await drain(first.stream);

		const other = await upstream.blobs.fetch({ did: DID, cid, space: SPACE_B });

		if (other.status === "stream") await drain(other.stream);

		expect(upstream.callCount()).toBe(2);
	});

	it("leaves no file behind when the bytes do not match the CID", async () => {
		const tampered = new Uint8Array(bytes);
		const last = tampered.byteLength - 1;

		tampered[last] = (tampered[last] ?? 0) ^ 0xff;

		const upstream = service(() => chunkedResponse(tampered));
		const result = await upstream.blobs.fetch({ did: DID, cid, space: SPACE });

		expect(result.status).toBe("stream");

		if (result.status !== "stream") return;

		const received: Uint8Array[] = [];

		await expect(
			(async () => {
				for await (const chunk of result.stream) received.push(chunk);
			})(),
		).rejects.toMatchObject({ name: "BlobRejectedError", reason: "cidMismatch" });

		expect(joined(received).byteLength).toBeLessThan(tampered.byteLength);

		await vi.waitFor(() => expect(upstream.originals.stats.filling).toBe(0));
		expect(await files()).toEqual([]);
		expect(upstream.originals.stats.files).toBe(0);
	});

	it("shares one fill between concurrent cold requests", async () => {
		let release: () => void = () => {
			return undefined;
		};

		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});

		const upstream = service(async () => {
			await gate;

			return chunkedResponse(bytes);
		});

		const pending = [
			upstream.blobs.fetch({ did: DID, cid, space: SPACE }),
			upstream.blobs.fetch({ did: DID, cid, space: SPACE, range: "bytes=10-19" }),
			upstream.blobs.fetch({ did: DID, cid, space: SPACE }),
		];

		release();

		const [full, ranged, again] = await Promise.all(pending);

		expect(upstream.callCount()).toBe(1);

		if (full?.status === "stream") expect(joined(await drain(full.stream))).toEqual(bytes);

		if (ranged?.status === "stream") {
			expect(joined(await drain(ranged.stream))).toEqual(bytes.subarray(10, 20));
		}

		if (again?.status === "stream") expect(joined(await drain(again.stream))).toEqual(bytes);
	});

	it("finishes the fill after the first client goes away", async () => {
		const upstream = service(() => chunkedResponse(bytes));
		const result = await upstream.blobs.fetch({ did: DID, cid, space: SPACE });

		expect(result.status).toBe("stream");

		if (result.status !== "stream") return;

		const iterator = result.stream[Symbol.asyncIterator]();

		await iterator.next();
		await iterator.return?.();
		await vi.waitFor(() => expect(upstream.originals.stats.files).toBe(1));

		const seek = await upstream.blobs.fetch({ did: DID, cid, space: SPACE, range: "bytes=50-" });

		expect(upstream.callCount()).toBe(1);

		if (seek.status === "stream") {
			expect(joined(await drain(seek.stream))).toEqual(bytes.subarray(50));
		}
	});

	it("waits for the fill to learn the size of a ranged blob without a declared length", async () => {
		const upstream = service(() => {
			const response = chunkedResponse(bytes);

			return new Response(response.body);
		});

		const result = await upstream.blobs.fetch({
			did: DID,
			cid,
			space: SPACE,
			range: "bytes=0-9",
		});

		expect(result).toMatchObject({
			status: "stream",
			totalSize: bytes.byteLength,
			length: 10,
			range: { start: 0, end: 9 },
		});

		if (result.status === "stream") {
			expect(joined(await drain(result.stream))).toEqual(bytes.subarray(0, 10));
		}
	});

	const small = (respond: () => Response = () => chunkedResponse(bytes)) => {
		const upstream = fakeSpaceClient(respond);
		const originals = new DiskOriginalCache({ directory });
		const sources: string[] = [];

		const blobs = new BlobService({
			spaceClient: upstream.client,
			hosts: staticHosts(),
			originals,
			onSource: (source, variant) => sources.push(`${source} ${variant}`),
		});

		return { blobs, originals, sources, callCount: upstream.callCount };
	};

	const keepSmall = async () => {
		const first = small();

		await first.blobs.fetch({ did: DID, cid, space: SPACE });
		await vi.waitFor(() => expect(first.originals.stats.files).toBe(1));
	};

	it("keeps blobs that fit in memory on disk across a restart", async () => {
		await keepSmall();

		const restarted = small();
		const request = { did: DID, cid, space: SPACE } as const;

		const found = await Promise.all([
			restarted.blobs.fetch(request),
			restarted.blobs.fetch(request),
		]);

		for (const blob of found) {
			expect(blob).toMatchObject({ status: "ok", mimeType: "image/png" });

			if (blob.status === "ok") expect(new Uint8Array(blob.bytes)).toEqual(bytes);
		}

		await restarted.blobs.fetch(request);

		expect(restarted.callCount()).toBe(0);
		expect(restarted.sources).toEqual(["disk full", "disk full", "memory full"]);
	});

	it("renders variants from an original on disk", async () => {
		await keepSmall();

		const restarted = small();

		const avatar = await restarted.blobs.fetch({
			did: DID,
			cid,
			space: SPACE,
			variant: "avatar",
		});

		expect(avatar).toMatchObject({ status: "ok", mimeType: "image/webp" });
		expect(restarted.callCount()).toBe(0);
	});

	it("asks upstream again when the file on disk is cut short", async () => {
		await keepSmall();

		const restarted = small();

		await restarted.originals.load();

		const [prefix = ""] = await readdir(directory);
		const [name = ""] = await readdir(join(directory, prefix));

		await truncate(join(directory, prefix, name), 20);

		const blob = await restarted.blobs.fetch({ did: DID, cid, space: SPACE });

		expect(blob).toMatchObject({ status: "ok" });
		expect(restarted.callCount()).toBe(1);
	});
});
