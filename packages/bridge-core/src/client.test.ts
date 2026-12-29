import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ColibriClient, ColibriRequestError, retryAfterSecondsOf } from "./client.js";

const readOnly = () => {
	return Response.json(
		{ error: "ReadOnly", message: "Colibri can't save changes right now." },
		{ status: 503 },
	);
};

const clientWith = (answers: (() => Response)[]) => {
	const fetcher = vi.fn(async () => (answers.shift() ?? (() => Response.json({})))());

	const client = new ColibriClient({
		appviewUrl: "https://spaces-api.colibri.test",
		appviewDid: "did:web:spaces-api.colibri.test",
		signer: { did: "did:plc:bridge", token: async () => "token" },
		fetch: fetcher as typeof fetch,
		readOnlyWaitMs: 60_000,
		readOnlyRetryMs: 10_000,
	});

	return { client, fetcher };
};

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("ColibriClient writes", () => {
	it("reports a failed connection as an unreachable AppView", async () => {
		const { client, fetcher } = clientWith([]);

		fetcher.mockRejectedValueOnce(new TypeError("fetch failed"));

		await expect(client.getConfiguration()).rejects.toMatchObject({
			status: 503,
			error: "Unreachable",
		});
	});

	it("holds writes while the network is read-only and sends them once it takes writes", async () => {
		const { client, fetcher } = clientWith([]);

		client.setWriteMode("readOnly");

		const write = client.procedure("social.colibri.beta.bridge.leave", {});

		await vi.advanceTimersByTimeAsync(30_000);

		expect(fetcher).not.toHaveBeenCalled();

		client.setWriteMode("normal");

		await expect(write).resolves.toEqual({});
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it("sends a held write after the longest wait", async () => {
		const { client, fetcher } = clientWith([]);

		client.setWriteMode("readOnly");

		const write = client.procedure("social.colibri.beta.bridge.leave", {});

		await vi.advanceTimersByTimeAsync(60_000);

		await expect(write).resolves.toEqual({});
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it("sends writes right away while queued", async () => {
		const { client, fetcher } = clientWith([]);

		client.setWriteMode("queued");

		await expect(client.procedure("social.colibri.beta.bridge.leave", {})).resolves.toEqual({});
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it("retries a write the node refused as read-only once", async () => {
		const { client, fetcher } = clientWith([readOnly]);

		const write = client.procedure("social.colibri.beta.bridge.leave", {});

		await vi.advanceTimersByTimeAsync(9_999);

		expect(fetcher).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1);

		await expect(write).resolves.toEqual({});
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it("gives up after the retry is refused too", async () => {
		const { client } = clientWith([readOnly, readOnly]);

		const write = client.procedure("social.colibri.beta.bridge.leave", {});
		const outcome = expect(write).rejects.toMatchObject({ error: "ReadOnly", status: 503 });

		await vi.advanceTimersByTimeAsync(10_000);
		await outcome;
	});
});

describe("ColibriClient channels", () => {
	it("lists a registration's channels", async () => {
		const channel = {
			space: "at:space/did:plc:community/social.colibri.beta.channel.text/general",
			type: "social.colibri.beta.channel.text",
			name: "general",
			viewer: { canRead: true, canPost: true },
		};

		const { client, fetcher } = clientWith([() => Response.json({ channels: [channel] })]);

		await expect(
			client.listChannels({ community: "did:plc:community", registration: "3lkbridgeaaaa" }),
		).resolves.toEqual([channel]);

		const [url] = fetcher.mock.calls[0] as unknown as [URL];

		expect(url.pathname).toBe("/xrpc/social.colibri.beta.bridge.listChannels");
		expect(url.searchParams.get("community")).toBe("did:plc:community");
		expect(url.searchParams.get("registration")).toBe("3lkbridgeaaaa");
	});
});

describe("ColibriClient reads", () => {
	it("lists messages with paging options and returns the cursor", async () => {
		const { client, fetcher } = clientWith([
			() => Response.json({ messages: [], cursor: "older" }),
		]);

		await expect(
			client.listMessages("at:space/did:plc:community/x/general", {
				around: "3lkmsg0000001",
				limit: 9,
			}),
		).resolves.toEqual({ messages: [], cursor: "older" });

		const [url] = fetcher.mock.calls[0] as unknown as [URL];

		expect(url.pathname).toBe("/xrpc/social.colibri.beta.channel.listMessages");
		expect(url.searchParams.get("around")).toBe("3lkmsg0000001");
		expect(url.searchParams.get("limit")).toBe("9");
		expect(url.searchParams.has("reverse")).toBe(false);
		expect(url.searchParams.has("cursor")).toBe(false);
	});

	it("lists a channel's threads", async () => {
		const { client, fetcher } = clientWith([() => Response.json({ threads: [] })]);

		await expect(
			client.listThreads({ community: "did:plc:community", channel: "at://general" }),
		).resolves.toEqual({ threads: [] });

		const [url] = fetcher.mock.calls[0] as unknown as [URL];

		expect(url.pathname).toBe("/xrpc/social.colibri.beta.thread.listThreads");
		expect(url.searchParams.get("channel")).toBe("at://general");
	});

	it("gets a member's standing", async () => {
		const standing = {
			did: "did:plc:member",
			member: true,
			owner: false,
			roles: [{ rkey: "3lkrole000001", name: "Mod", position: 2 }],
			permissions: ["moderation.hide"],
		};

		const { client, fetcher } = clientWith([() => Response.json(standing)]);

		await expect(
			client.getMember({
				community: "did:plc:community",
				registration: "3lkbridgeaaaa",
				did: "did:plc:member",
				channel: "at://general",
			}),
		).resolves.toEqual(standing);

		const [url] = fetcher.mock.calls[0] as unknown as [URL];

		expect(url.pathname).toBe("/xrpc/social.colibri.beta.bridge.getMember");
		expect(url.searchParams.get("did")).toBe("did:plc:member");
		expect(url.searchParams.get("channel")).toBe("at://general");
	});
});

describe("ColibriClient rate limits", () => {
	const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
	const OTHER = "did:plc:otherxxxxxxxxxxxxxxxxxxxxxxx";

	const limited = () => {
		return Response.json(
			{ error: "RateLimitExceeded", message: "slow down" },
			{ status: 429, headers: { "retry-after": "20" } },
		);
	};

	it("reads retry-after or a ratelimit-reset epoch", () => {
		const now = 1_800_000_000_000;

		expect(retryAfterSecondsOf(new Headers({ "retry-after": "5" }), now)).toBe(5);

		expect(
			retryAfterSecondsOf(new Headers({ "ratelimit-reset": String(now / 1000 + 45) }), now),
		).toBe(45);

		expect(retryAfterSecondsOf(new Headers(), now)).toBeNull();
	});

	it("holds a community's writes until its rate limit passes", async () => {
		const { client, fetcher } = clientWith([limited]);
		const input = { community: COMMUNITY, registration: "3lkbridgeaaaa" };

		const first: unknown = await client
			.procedure("social.colibri.beta.bridge.leave", input)
			.catch((error: unknown) => error);

		expect(first).toBeInstanceOf(ColibriRequestError);
		expect((first as ColibriRequestError).retryAfterSeconds).toBe(20);

		const second = client.procedure("social.colibri.beta.bridge.leave", input);

		const other = client.procedure("social.colibri.beta.bridge.leave", {
			...input,
			community: OTHER,
		});

		await expect(other).resolves.toEqual({});
		expect(fetcher).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(19_000);

		expect(fetcher).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(1_000);

		await expect(second).resolves.toEqual({});
		expect(fetcher).toHaveBeenCalledTimes(3);
	});

	it("sends room lists and import progress while a community's writes are held", async () => {
		const { client, fetcher } = clientWith([limited]);
		const ref = { community: COMMUNITY, registration: "3lkbridgeaaaa" };

		await client.procedure("social.colibri.beta.bridge.leave", ref).catch(() => {});

		await expect(client.putRemoteRooms(ref, [{ id: "room-1", name: "general" }])).resolves.toBe(
			undefined,
		);

		await expect(
			client.reportBackfill({
				...ref,
				channel: "at://general",
				requestedAt: "2026-12-03T00:00:00.000Z",
				state: "running",
				from: "2026-01-01T00:00:00.000Z",
				until: "2026-12-03T00:00:00.000Z",
				imported: 25,
			}),
		).resolves.toBe(undefined);

		expect(fetcher).toHaveBeenCalledTimes(3);
	});
});
