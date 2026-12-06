import { describe, expect, it, vi } from "vitest";
import { classifyHealth, createPdsSoftware } from "./pds-software.js";

const HOUR_MS = 60 * 60 * 1000;

const healthFetch = (body: unknown) => {
	return vi.fn(async () => Response.json(body));
};

describe("classifyHealth", () => {
	it("recognises each implementation from its health body", () => {
		expect(classifyHealth({ version: "0.4.5037" })).toBe("Reference PDS");

		expect(classifyHealth({ version: "0.6.0", spacesMigration: { total: 3 } })).toBe("Spaces PDS");

		expect(classifyHealth({ version: "cocoon 2ccf26e", spacesMigration: {} })).toBe("Cocoon");

		expect(classifyHealth({ version: "tranquil 0.9.1" })).toBe("Tranquil");
	});

	it("files unknown bodies under other", () => {
		expect(classifyHealth({ version: "fe4a2fe44c68" })).toBe("other");
		expect(classifyHealth({})).toBe("other");
		expect(classifyHealth(null)).toBe("other");
		expect(classifyHealth("ok")).toBe("other");
	});
});

describe("createPdsSoftware", () => {
	it("names Bluesky hosts without a request", async () => {
		const fetch = healthFetch({ version: "0.4.0" });
		const software = createPdsSoftware({ fetch });

		expect(await software.lookup("https://morel.us-east.host.bsky.network")).toBe("Bluesky");

		expect(await software.lookup("https://bsky.social")).toBe("Bluesky");
		expect(fetch).not.toHaveBeenCalled();
	});

	it("probes the health endpoint and caches the answer for a day", async () => {
		let clock = 0;
		const fetch = healthFetch({ version: "tranquil 0.9.1" });
		const software = createPdsSoftware({ fetch, now: () => clock });

		expect(await software.lookup("https://tranquil.farm")).toBe("Tranquil");

		expect(fetch).toHaveBeenCalledWith(
			new URL("https://tranquil.farm/xrpc/_health"),
			expect.anything(),
		);

		clock += 23 * HOUR_MS;
		await software.lookup("https://tranquil.farm");

		expect(fetch).toHaveBeenCalledTimes(1);

		clock += HOUR_MS;
		await software.lookup("https://tranquil.farm");

		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("retries an unknown answer after an hour", async () => {
		let clock = 0;
		const fetch = healthFetch({ version: "mystery" });
		const software = createPdsSoftware({ fetch, now: () => clock });

		expect(await software.lookup("https://pds.example.com")).toBe("other");

		clock += HOUR_MS;
		await software.lookup("https://pds.example.com");

		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("files failed and timed out probes under other", async () => {
		const failing = createPdsSoftware({
			fetch: vi.fn(async () => new Response("nope", { status: 502 })),
		});

		const hanging = createPdsSoftware({
			timeoutMs: 10,
			fetch: vi.fn(
				(_url: string | URL | Request, init?: RequestInit) =>
					new Promise<Response>((_resolve, reject) => {
						init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
					}),
			),
		});

		expect(await failing.lookup("https://down.example.com")).toBe("other");
		expect(await hanging.lookup("https://slow.example.com")).toBe("other");
		expect(await failing.lookup("not a url")).toBe("other");
	});

	it("shares one probe between concurrent lookups and caps parallel probes", async () => {
		let active = 0;
		let peak = 0;

		const fetch = vi.fn(async () => {
			active += 1;
			peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, 5));
			active -= 1;

			return Response.json({ version: "0.4.0" });
		});

		const software = createPdsSoftware({ fetch, concurrency: 2 });
		const hosts = ["a", "b", "c", "d", "e"].map((h) => `https://${h}.example`);

		await Promise.all([...hosts, ...hosts].map((h) => software.lookup(h)));

		expect(fetch).toHaveBeenCalledTimes(5);
		expect(peak).toBe(2);
	});
});
