import { describe, expect, it, vi } from "vitest";
import { localRouteFetch } from "./local-route.js";

const recorder = () => {
	return vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response("{}"));
};

const route = {
	publicUrl: "https://colibri.social",
	localUrl: "http://pds:3000",
};

const calledUrl = (fetchImpl: ReturnType<typeof recorder>): string => {
	const [input] = fetchImpl.mock.calls[0] ?? [];

	if (input instanceof Request) return input.url;

	return String(input);
};

describe("localRouteFetch", () => {
	it("sends a request for the public origin to the local address", async () => {
		const fetchImpl = recorder();
		const routed = localRouteFetch(route, fetchImpl);

		await routed("https://colibri.social/xrpc/com.atproto.space.listWriters?limit=1000", {
			method: "GET",
		});

		expect(calledUrl(fetchImpl)).toBe(
			"http://pds:3000/xrpc/com.atproto.space.listWriters?limit=1000",
		);

		expect(fetchImpl.mock.calls[0]?.[1]).toEqual({ method: "GET" });
	});

	it("leaves other hosts alone", async () => {
		const fetchImpl = recorder();
		const routed = localRouteFetch(route, fetchImpl);

		await routed("https://bsky.social/xrpc/_health");

		expect(calledUrl(fetchImpl)).toBe("https://bsky.social/xrpc/_health");
	});

	it("rewrites a Request and keeps its method and headers", async () => {
		const fetchImpl = recorder();
		const routed = localRouteFetch(route, fetchImpl);

		const request = new Request("https://colibri.social/xrpc/com.atproto.space.putRecord", {
			method: "POST",
			headers: { authorization: "Bearer token" },
			body: "{}",
		});

		await routed(request);

		const [sent] = fetchImpl.mock.calls[0] ?? [];

		expect(sent).toBeInstanceOf(Request);
		expect((sent as Request).url).toBe("http://pds:3000/xrpc/com.atproto.space.putRecord");
		expect((sent as Request).method).toBe("POST");
		expect((sent as Request).headers.get("authorization")).toBe("Bearer token");
	});

	it("matches the origin only, so a lookalike host passes through", async () => {
		const fetchImpl = recorder();
		const routed = localRouteFetch(route, fetchImpl);

		await routed(new URL("https://colibri.social.example/xrpc/_health"));

		expect(calledUrl(fetchImpl)).toBe("https://colibri.social.example/xrpc/_health");
	});

	const connectFailure = (code: string) => {
		return new TypeError("fetch failed", { cause: { code } });
	};

	it("falls back to the public URL when the local address can't be reached", async () => {
		const fetchImpl = recorder();
		const fallbacks: unknown[] = [];

		fetchImpl.mockRejectedValueOnce(connectFailure("ENOTFOUND"));

		const routed = localRouteFetch(
			{ ...route, onFallback: (error) => void fallbacks.push(error) },
			fetchImpl,
		);

		await routed("https://colibri.social/xrpc/_health");

		expect(fetchImpl.mock.calls.map(([input]) => String(input))).toEqual([
			"http://pds:3000/xrpc/_health",
			"https://colibri.social/xrpc/_health",
		]);

		expect(fallbacks).toHaveLength(1);
	});

	it("stays on the public URL for a while after the local address failed", async () => {
		const fetchImpl = recorder();
		let clock = 0;

		fetchImpl.mockRejectedValueOnce(connectFailure("ECONNREFUSED"));

		const routed = localRouteFetch(
			{ ...route, retryLocalAfterMs: 60_000, now: () => clock },
			fetchImpl,
		);

		await routed("https://colibri.social/xrpc/a");

		clock = 30_000;
		await routed("https://colibri.social/xrpc/b");

		clock = 61_000;
		await routed("https://colibri.social/xrpc/c");

		expect(fetchImpl.mock.calls.map(([input]) => String(input))).toEqual([
			"http://pds:3000/xrpc/a",
			"https://colibri.social/xrpc/a",
			"https://colibri.social/xrpc/b",
			"http://pds:3000/xrpc/c",
		]);
	});

	it("does not resend a request that failed after connecting", async () => {
		const fetchImpl = recorder();

		fetchImpl.mockRejectedValueOnce(connectFailure("UND_ERR_SOCKET"));

		const routed = localRouteFetch(route, fetchImpl);

		await expect(routed("https://colibri.social/xrpc/a", { method: "POST" })).rejects.toThrow(
			"fetch failed",
		);

		expect(fetchImpl).toHaveBeenCalledOnce();
	});

	it("resends a Request with its body after a connect failure", async () => {
		const fetchImpl = recorder();

		fetchImpl.mockRejectedValueOnce(connectFailure("EHOSTUNREACH"));

		const routed = localRouteFetch(route, fetchImpl);

		await routed(
			new Request("https://colibri.social/xrpc/a", {
				method: "POST",
				body: "payload",
			}),
		);

		const [retried] = fetchImpl.mock.calls[1] ?? [];

		expect((retried as Request).url).toBe("https://colibri.social/xrpc/a");
		expect(await (retried as Request).text()).toBe("payload");
	});
});
