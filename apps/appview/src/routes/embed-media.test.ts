import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer as createXrpcServer } from "@atproto/xrpc-server";
import { guardedStream } from "@colibri-social/embeds";
import { Agent, buildConnector } from "undici";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "../context.js";
import { type EmbedMediaKind, embedMediaUrl } from "../embed-token.js";
import { mountEmbedMediaRoutes } from "./embed-media.js";

const MB = 1024 * 1024;
const SIGNING_KEY = "ab".repeat(32);
const TARGET = "http://media.test/file";

const closers: (() => Promise<unknown>)[] = [];

const listen = async (handler: RequestListener): Promise<number> => {
	const server: Server = createServer(handler);

	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});

	closers.push(() => {
		server.closeAllConnections();

		return new Promise((resolve) => server.close(resolve));
	});

	return (server.address() as AddressInfo).port;
};

const setup = async (origin: RequestListener) => {
	const originPort = await listen(origin);
	const connect = buildConnector({});

	const dispatcher = new Agent({
		connect: (options, callback) => {
			connect({ ...options, hostname: "127.0.0.1", port: String(originPort) }, callback);
		},
	});

	closers.push(() => dispatcher.destroy());

	const warn = vi.fn();
	const server = createXrpcServer(undefined, { catchall: undefined });

	mountEmbedMediaRoutes(
		{ config: { SIGNING_KEY }, log: { warn, error: vi.fn() } } as unknown as AppContext,
		server.routes,
		(url, options) => {
			return guardedStream(url, {
				...options,
				dispatcher,
				resolveHost: async () => [{ address: "93.184.216.34", family: 4 }],
			});
		},
	);

	const port = await listen(server.router);

	const urlFor = (kind: EmbedMediaKind) => {
		return embedMediaUrl(
			{
				publicUrl: `http://127.0.0.1:${port}`,
				signingKey: SIGNING_KEY,
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			kind,
			TARGET,
		);
	};

	return { urlFor, warn };
};

const bytesOf = async (response: Response) => {
	return Buffer.from(await response.arrayBuffer());
};

afterEach(async () => {
	for (const close of closers.splice(0).reverse()) await close();
});

describe("embed media routes", () => {
	it("serves a GIF larger than 8 MB in full", async () => {
		const gif = Buffer.alloc(21 * MB, 7);

		gif.write("the end", gif.length - 7);

		const { urlFor, warn } = await setup((_req, res) => {
			res.writeHead(200, { "content-type": "image/gif", "content-length": gif.length });
			res.end(gif);
		});

		const response = await fetch(urlFor("image"));
		const body = await bytesOf(response);

		expect(response.status).toBe(200);
		expect(response.headers.get("content-length")).toBe(String(gif.length));
		expect(body.equals(gif)).toBe(true);
		expect(warn).not.toHaveBeenCalled();
	});

	it("serves a file whose origin sends no content length", async () => {
		const { urlFor } = await setup((_req, res) => {
			res.writeHead(200, { "content-type": "image/gif" });
			res.write("GIF");
			res.end("89a");
		});

		const response = await fetch(urlFor("image"));

		expect(response.headers.get("content-length")).toBeNull();
		expect((await bytesOf(response)).toString()).toBe("GIF89a");
	});

	it("stops at 75 MB and logs a warning", async () => {
		const { urlFor, warn } = await setup((_req, res) => {
			res.writeHead(200, { "content-type": "image/gif", "content-length": 76 * MB });
			res.end(Buffer.alloc(76 * MB));
		});

		const response = await fetch(urlFor("image"));

		expect((await bytesOf(response)).length).toBe(75 * MB);
		expect(response.headers.get("content-length")).toBe(String(75 * MB));

		expect(warn).toHaveBeenCalledWith(
			{ kind: "image", host: "media.test", cap: 75 * MB },
			"embed.overCap",
		);
	});

	it("shortens a video range to the cap and reports the range it served", async () => {
		const size = 20 * MB;

		const { urlFor, warn } = await setup((req, res) => {
			const start = Number(/^bytes=(\d+)-/.exec(req.headers.range ?? "")?.[1]);

			res.writeHead(206, {
				"content-type": "video/mp4",
				"content-length": size - start,
				"content-range": `bytes ${start}-${size - 1}/${size}`,
			});

			res.end(Buffer.alloc(size - start));
		});

		const first = await fetch(urlFor("video"), { headers: { range: "bytes=0-" } });

		expect(first.status).toBe(206);
		expect(first.headers.get("content-range")).toBe(`bytes 0-${16 * MB - 1}/${size}`);
		expect((await bytesOf(first)).length).toBe(16 * MB);

		const rest = await fetch(urlFor("video"), { headers: { range: `bytes=${16 * MB}-` } });

		expect(rest.headers.get("content-range")).toBe(`bytes ${16 * MB}-${size - 1}/${size}`);
		expect((await bytesOf(rest)).length).toBe(4 * MB);
		expect(warn).not.toHaveBeenCalled();
	});

	it("fails the response when the origin drops the connection partway", async () => {
		const { urlFor, warn } = await setup((_req, res) => {
			res.writeHead(200, { "content-type": "image/gif", "content-length": MB });
			res.write(Buffer.alloc(1000), () => setTimeout(() => res.destroy(), 20));
		});

		await expect(fetch(urlFor("image")).then(bytesOf)).rejects.toThrow();

		expect(warn).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "image", host: "media.test" }),
			"embed.streamFailed",
		);
	});

	it("drops the origin connection when the reader leaves", async () => {
		let closed = false;

		const { urlFor, warn } = await setup((_req, res) => {
			res.writeHead(200, { "content-type": "image/gif", "content-length": 40 * MB });
			res.write(Buffer.alloc(1000));

			res.on("close", () => {
				closed = true;
			});
		});

		const controller = new AbortController();

		await fetch(urlFor("image"), { signal: controller.signal });
		controller.abort();

		await vi.waitFor(() => expect(closed).toBe(true));
		expect(warn).not.toHaveBeenCalled();
	});

	it("rejects types that are not images", async () => {
		const { urlFor } = await setup((_req, res) => {
			res.writeHead(200, { "content-type": "text/html" });
			res.end("<p>hi</p>");
		});

		const response = await fetch(urlFor("image"));

		expect(response.status).toBe(415);
	});
});
