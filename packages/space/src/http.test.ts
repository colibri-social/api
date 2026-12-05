import { describe, expect, it } from "vitest";
import { XrpcError } from "./errors.js";
import { retryAfterOf, XrpcClient } from "./http.js";

const wait = (ms: number) => {
	return new Promise((resolve) => setTimeout(resolve, ms));
};

const encoder = new TextEncoder();

type Captured = { signal: AbortSignal | undefined };

const slowBody = (gaps: number[], signal?: AbortSignal) => {
	return new ReadableStream<Uint8Array>({
		async start(controller) {
			for (const gap of gaps) {
				await wait(gap);

				if (signal?.aborted) return;

				controller.enqueue(encoder.encode("x"));
			}

			controller.close();
		},
	});
};

const clientWith = (
	respond: (signal: AbortSignal | undefined) => Promise<Response>,
	captured: Captured = { signal: undefined },
) => {
	return new XrpcClient({
		service: "https://pds.test",
		timeoutMs: 60,
		idleTimeoutMs: 60,
		fetch: async (_input, init) => {
			captured.signal = init?.signal ?? undefined;

			return respond(captured.signal);
		},
	});
};

describe("XrpcClient.stream", () => {
	it("keeps a slow body going past the request timeout while chunks keep arriving", async () => {
		const client = clientWith(async () => new Response(slowBody([30, 30, 30, 30])));

		const response = await client.stream("com.atproto.space.getBlob");

		expect(await response.text()).toBe("xxxx");
	});

	it("aborts a body that stops sending chunks", async () => {
		const captured: Captured = { signal: undefined };
		const client = clientWith(async (signal) => new Response(slowBody([0, 500], signal)), captured);

		const response = await client.stream("com.atproto.space.getBlob");

		await expect(response.text()).rejects.toMatchObject({
			name: "XrpcError",
			code: "UpstreamTimeout",
		});

		expect(captured.signal?.aborted).toBe(true);
	});

	it("gives up when the response headers never arrive", async () => {
		const client = clientWith(
			(signal) =>
				new Promise<Response>((_resolve, reject) => {
					signal?.addEventListener("abort", () => reject(signal.reason));
				}),
		);

		await expect(client.stream("com.atproto.space.getBlob")).rejects.toMatchObject({
			name: "XrpcError",
			status: 504,
			code: "UpstreamTimeout",
		});
	});

	it("keeps the status and headers of the upstream response", async () => {
		const client = clientWith(
			async () =>
				new Response(slowBody([0]), {
					status: 200,
					headers: { "content-length": "1", "content-type": "image/png" },
				}),
		);

		const response = await client.stream("com.atproto.space.getBlob");

		expect(response.status).toBe(200);
		expect(response.headers.get("content-length")).toBe("1");
		expect(response.headers.get("content-type")).toBe("image/png");
	});
});

describe("XrpcClient.query", () => {
	it("still bounds the whole request with the timeout", async () => {
		const captured: Captured = { signal: undefined };
		const client = clientWith(async () => Response.json({ ok: true }), captured);

		expect(await client.query("com.atproto.space.listBlobs")).toEqual({ ok: true });
		expect(captured.signal?.aborted).toBe(false);
		await wait(100);
		expect(captured.signal?.aborted).toBe(true);
	});

	it("reports a host that never answers as an upstream timeout", async () => {
		const client = clientWith(
			(signal) =>
				new Promise<Response>((_resolve, reject) => {
					signal?.addEventListener("abort", () => reject(signal.reason));
				}),
		);

		await expect(
			client.procedure("com.atproto.space.putRecord", { record: {} }),
		).rejects.toMatchObject({
			name: "XrpcError",
			status: 504,
			code: "UpstreamTimeout",
			method: "com.atproto.space.putRecord",
		});
	});
});

describe("XrpcClient.upload", () => {
	const bytes = new Uint8Array([1, 2, 3]);

	it("sends the raw bytes through the fetch of a fetch auth", async () => {
		const requests: { url: string; init: RequestInit | undefined }[] = [];
		const client = clientWith(async () => Response.json({ default: true }));

		const answer = await client.upload("com.atproto.repo.uploadBlob", bytes, "image/webp", {
			kind: "fetch",
			fetch: async (input, init) => {
				requests.push({ url: String(input), init });

				return Response.json({ blob: { size: 3 } });
			},
		});

		expect(answer).toEqual({ blob: { size: 3 } });
		expect(requests).toHaveLength(1);
		expect(requests[0]?.url).toBe("https://pds.test/xrpc/com.atproto.repo.uploadBlob");
		expect(requests[0]?.init?.body).toBe(bytes);
		expect(new Headers(requests[0]?.init?.headers).get("content-type")).toBe("image/webp");
	});

	it("sends a bearer token", async () => {
		let headers: Headers | undefined;

		const client = new XrpcClient({
			service: "https://pds.test",
			fetch: async (_input, init) => {
				headers = new Headers(init?.headers);

				return Response.json({ blob: {} });
			},
		});

		await client.upload("com.atproto.repo.uploadBlob", bytes, "image/png", {
			kind: "bearer",
			token: "token",
		});

		expect(headers?.get("authorization")).toBe("Bearer token");
	});

	it("rejects with an XrpcError when the PDS refuses", async () => {
		const client = clientWith(async () => new Response("", { status: 401 }));

		const failure = await client
			.upload("com.atproto.repo.uploadBlob", bytes, "image/png")
			.catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(XrpcError);
		expect(failure).toMatchObject({ status: 401, code: "AuthRequired" });
	});
});

describe("retryAfterOf", () => {
	const now = 1_800_000_000_000;

	it("reads retry-after seconds", () => {
		expect(retryAfterOf(new Headers({ "retry-after": "12" }), now)).toBe(12);
	});

	it("reads a ratelimit-reset epoch", () => {
		const headers = new Headers({ "ratelimit-reset": String(now / 1000 + 90) });

		expect(retryAfterOf(headers, now)).toBe(90);
	});

	it("reads a ratelimit-reset delta", () => {
		expect(retryAfterOf(new Headers({ "ratelimit-reset": "30" }), now)).toBe(30);
	});

	it("returns null without a usable header", () => {
		expect(retryAfterOf(new Headers(), now)).toBeNull();

		expect(
			retryAfterOf(new Headers({ "ratelimit-reset": String(now / 1000 - 5) }), now),
		).toBeNull();
	});
});

describe("XrpcClient rate limits", () => {
	it("keeps the upstream retry hint on a 429", async () => {
		const client = clientWith(async () => {
			return Response.json(
				{ error: "RateLimitExceeded", message: "Rate Limit Exceeded" },
				{ status: 429, headers: { "retry-after": "40" } },
			);
		});

		const failure: unknown = await client
			.query("com.atproto.space.listBlobs")
			.catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(XrpcError);
		expect((failure as XrpcError).isRateLimited).toBe(true);
		expect((failure as XrpcError).retryAfterSeconds).toBe(40);
	});
});

describe("XrpcClient auth headers", () => {
	const headersSent = async (auth: Parameters<XrpcClient["query"]>[2]) => {
		let sent = new Headers();

		const client = new XrpcClient({
			service: "https://pds.test",
			fetch: async (_input, init) => {
				sent = new Headers(init?.headers);

				return Response.json({ ok: true });
			},
		});

		await client.query("com.atproto.server.describeServer", {}, auth);

		return sent;
	};

	it("adds the headers an auth carries", async () => {
		const sent = await headersSent({
			kind: "bearer",
			token: "jwt",
			headers: { "x-ratelimit-bypass": "key" },
		});

		expect(sent.get("x-ratelimit-bypass")).toBe("key");
		expect(sent.get("authorization")).toBe("Bearer jwt");
	});

	it("passes them through a fetch auth", async () => {
		let sent = new Headers();
		const client = new XrpcClient({ service: "https://pds.test" });

		await client.procedure(
			"com.atproto.space.createRecord",
			{},
			{
				kind: "fetch",
				fetch: async (_input, init) => {
					sent = new Headers(init?.headers);

					return Response.json({});
				},
				headers: { "x-ratelimit-bypass": "key" },
			},
		);

		expect(sent.get("x-ratelimit-bypass")).toBe("key");
	});

	it("sends none without them", async () => {
		const sent = await headersSent({ kind: "none" });

		expect(sent.has("x-ratelimit-bypass")).toBe(false);
	});
});
