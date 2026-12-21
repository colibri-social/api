import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepAliveFetch, originRouteFetch } from "./outbound-fetch.js";

const UNDICI_DEFAULT_KEEP_ALIVE_MS = 4_000;

const connectFailure = (code: string): TypeError => {
	return new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
};

const recorder = () => {
	return vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response("{}"));
};

const hostHeader = (request: string): string => {
	return /^host: (.+)$/im.exec(request)?.[1]?.trim() ?? "";
};

describe("keepAliveFetch", () => {
	let server: Server;
	let port: number;
	let connections: number;
	let hosts: string[];
	let sockets: Socket[];

	beforeEach(async () => {
		connections = 0;
		hosts = [];
		sockets = [];

		server = createServer((socket) => {
			connections += 1;
			sockets.push(socket);

			socket.on("data", (chunk) => {
				hosts.push(hostHeader(chunk.toString()));
				socket.write("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok");
			});
		});

		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		port = (server.address() as AddressInfo).port;
	});

	afterEach(async () => {
		for (const socket of sockets) socket.destroy();

		await new Promise((resolve) => server.close(resolve));
	});

	it("connects a pinned hostname to its address and keeps the Host header", async () => {
		const fetchImpl = keepAliveFetch({ hostname: "pds.invalid", address: "127.0.0.1" });
		const response = await fetchImpl(`http://pds.invalid:${port}/xrpc/_health`);

		expect(await response.text()).toBe("ok");
		expect(hosts).toEqual([`pds.invalid:${port}`]);
	});

	it("keeps a connection open past undici's default when the server sends no hint", async () => {
		const fetchImpl = keepAliveFetch();

		await (await fetchImpl(`http://127.0.0.1:${port}/a`)).text();

		await new Promise((resolve) => {
			setTimeout(resolve, UNDICI_DEFAULT_KEEP_ALIVE_MS + 500);
		});

		await (await fetchImpl(`http://127.0.0.1:${port}/b`)).text();

		expect(connections).toBe(1);
	}, 10_000);
});

describe("originRouteFetch", () => {
	const route = {
		publicUrl: "https://colibri.social",
		originHost: "hel-1.example.ts.net",
	};

	it("sends requests for the public origin through the origin", async () => {
		const viaOrigin = recorder();
		const fallback = recorder();
		const routed = originRouteFetch(route, viaOrigin, fallback);

		await routed("https://colibri.social/xrpc/com.atproto.sync.getBlob?cid=x");

		expect(viaOrigin).toHaveBeenCalledOnce();
		expect(fallback).not.toHaveBeenCalled();
	});

	it("leaves other hosts alone", async () => {
		const viaOrigin = recorder();
		const fallback = recorder();
		const routed = originRouteFetch(route, viaOrigin, fallback);

		await routed("https://eurosky.social/xrpc/_health");

		expect(viaOrigin).not.toHaveBeenCalled();
		expect(fallback).toHaveBeenCalledOnce();
	});

	it("falls back to the public route when the origin can't be reached, then retries it later", async () => {
		let time = 0;
		const viaOrigin = vi.fn(async () => Promise.reject(connectFailure("EHOSTUNREACH")));
		const fallback = recorder();
		const onFallback = vi.fn();

		const routed = originRouteFetch(
			{ ...route, now: () => time, retryOriginAfterMs: 1_000, onFallback },
			viaOrigin,
			fallback,
		);

		await routed("https://colibri.social/xrpc/_health");
		await routed("https://colibri.social/xrpc/_health");

		time = 1_000;
		await routed("https://colibri.social/xrpc/_health");

		expect(viaOrigin).toHaveBeenCalledTimes(2);
		expect(fallback).toHaveBeenCalledTimes(3);
		expect(onFallback).toHaveBeenCalledTimes(2);
	});

	it("falls back when the origin presents a certificate for another name", async () => {
		const viaOrigin = vi.fn(async () =>
			Promise.reject(connectFailure("ERR_TLS_CERT_ALTNAME_INVALID")),
		);

		const fallback = recorder();
		const routed = originRouteFetch(route, viaOrigin, fallback);

		await routed("https://colibri.social/xrpc/_health");

		expect(fallback).toHaveBeenCalledOnce();
	});

	it("throws errors that happen after the request went out", async () => {
		const viaOrigin = vi.fn(async () => Promise.reject(connectFailure("ECONNRESET")));
		const fallback = recorder();
		const routed = originRouteFetch(route, viaOrigin, fallback);

		await expect(routed("https://colibri.social/xrpc/_health")).rejects.toThrow("fetch failed");
		expect(fallback).not.toHaveBeenCalled();
	});
});
