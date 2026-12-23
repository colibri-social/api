import { afterEach, describe, expect, it, vi } from "vitest";
import { type Blocklist, type BlocklistOptions, createBlocklist } from "./blocklist.js";
import { hostKey } from "./host-index.js";

const ALICE = "did:plc:alice";
const LABELER = "did:plc:labeler";

let blocklist: Blocklist | undefined;

const create = (overrides: Partial<BlocklistOptions> = {}) => {
	blocklist = createBlocklist({
		source: LABELER,
		ownHosts: ["https://own.example", undefined],
		store: { active: async () => ["bad.example"] },
		identity: { resolveDid: vi.fn(async () => ({ pds: "https://BAD.example/" }) as never) },
		log: { warn: vi.fn() } as never,
		...overrides,
	});

	return blocklist;
};

afterEach(() => blocklist?.stop());

describe("hostKey", () => {
	it("compares hosts without case, path or default port", () => {
		expect(hostKey("https://Bad.Example/")).toBe("bad.example");
		expect(hostKey("https://bad.example.:443/x")).toBe("bad.example");
		expect(hostKey("https://bad.example:8443")).toBe("bad.example:8443");
		expect(hostKey("at://did:plc:alice")).toBeNull();
	});
});

describe("the blocklist", () => {
	it("blocks accounts by the exact host of their PDS", async () => {
		const list = create();

		await list.reload();

		expect(await list.isActorBlocked(ALICE, "auth")).toBe(true);
		expect(await list.isHostBlocked("https://sub.bad.example")).toBe(false);
	});

	it("never blocks this AppView's own PDS", async () => {
		const list = create({ store: { active: async () => ["own.example"] } });

		await list.reload();

		expect(list.size).toBe(0);
		expect(await list.isHostBlocked("https://own.example")).toBe(false);
	});

	it("lets an index with false positives decide through confirm", async () => {
		const confirm = vi.fn(async (host: string) => host === "bad.example");

		const list = create({
			createIndex: () => ({ size: 1, mightContain: () => true, confirm }),
		});

		await list.reload();

		expect(await list.isHostBlocked("https://good.example")).toBe(false);
		expect(await list.isHostBlocked("https://bad.example")).toBe(true);
		expect(confirm).toHaveBeenCalledTimes(2);
	});

	it("resolves nobody while no host is blocked", async () => {
		const resolveDid = vi.fn();
		const list = create({ store: { active: async () => [] }, identity: { resolveDid } });

		await list.reload();

		expect(await list.isActorBlocked(ALICE, "auth")).toBe(false);
		expect(resolveDid).not.toHaveBeenCalled();
	});

	it("tells listeners about changes only and keeps the hosts when a reload fails", async () => {
		const active = vi.fn(async () => ["bad.example"]);
		const list = create({ store: { active } });
		const listener = vi.fn();

		list.subscribe(listener);
		await list.reload();
		await list.reload();
		active.mockRejectedValueOnce(new Error("no database"));
		await list.reload();

		expect(listener).toHaveBeenCalledOnce();
		expect(await list.isHostBlocked("https://bad.example")).toBe(true);
	});
});
