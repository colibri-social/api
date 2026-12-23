import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catchUpIdleSpaces } from "./idle-catch-up.js";

const WINDOW_MS = 10_000;

const setUp = (uris: string[]) => {
	const controller = new AbortController();

	const engine = {
		isIdle: vi.fn((_space: string) => true),
		sweepSpace: vi.fn(async (_space: string) => {}),
	};

	const store = {
		listSpaces: async () => uris.map((uri) => ({ uri, authority: "did:plc:community" })),
		sweepEligible: vi.fn(async (_space: string) => true),
	};

	const log = { info: vi.fn(), warn: vi.fn() };

	const run = () => {
		return catchUpIdleSpaces({
			engine,
			store,
			log,
			signal: controller.signal,
			windowMs: WINDOW_MS,
		});
	};

	const swept = () => {
		return engine.sweepSpace.mock.calls.map(([space]) => space);
	};

	return { controller, engine, store, log, run, swept };
};

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("checking idle Spaces after a start", () => {
	it("spreads the checks evenly over the window", async () => {
		const { run, swept, log } = setUp(["a", "b", "c", "d", "e"]);
		const done = run();

		await vi.advanceTimersByTimeAsync(0);
		expect(swept()).toEqual(["a"]);

		await vi.advanceTimersByTimeAsync(2_000);
		expect(swept()).toEqual(["a", "b"]);

		await vi.advanceTimersByTimeAsync(6_000);
		expect(swept()).toEqual(["a", "b", "c", "d", "e"]);

		await done;

		expect(log.info).toHaveBeenCalledWith(
			{ spaces: 5, checked: 5, tookMs: 8_000 },
			"sync.idleSpacesChecked",
		);
	});

	it("leaves out Spaces that are active or became active before their turn", async () => {
		const { run, swept, engine } = setUp(["active", "quiet", "woken"]);
		const active = new Set(["active"]);

		engine.isIdle.mockImplementation((space) => !active.has(space));

		const done = run();

		await vi.advanceTimersByTimeAsync(0);
		active.add("woken");
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await done;

		expect(swept()).toEqual(["quiet"]);
	});

	it("leaves out threads that are too old to sweep", async () => {
		const { run, swept, store } = setUp(["old", "recent"]);

		store.sweepEligible.mockImplementation(async (space) => space !== "old");

		const done = run();

		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await done;

		expect(swept()).toEqual(["recent"]);
	});

	it("goes on after a check fails", async () => {
		const { run, swept, engine, log } = setUp(["broken", "fine"]);

		engine.sweepSpace.mockRejectedValueOnce(new Error("the host is down"));

		const done = run();

		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await done;

		expect(swept()).toEqual(["broken", "fine"]);

		expect(log.warn).toHaveBeenCalledWith(
			expect.objectContaining({ space: "broken" }),
			"sweep.failed",
		);
	});

	it("runs at most four checks at once", async () => {
		const { run, swept, engine } = setUp(Array.from({ length: 20 }, (_, index) => `${index}`));
		const release: Array<() => void> = [];

		engine.sweepSpace.mockImplementation(() => new Promise((resolve) => release.push(resolve)));

		void run();
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(swept()).toHaveLength(4);

		release[0]?.();
		await vi.advanceTimersByTimeAsync(0);
		expect(swept()).toHaveLength(5);
	});

	it("stops as soon as the node gives up the main role", async () => {
		const { run, swept, controller, log } = setUp(["a", "b", "c"]);
		const done = run();

		await vi.advanceTimersByTimeAsync(0);
		controller.abort();
		await done;
		await vi.advanceTimersByTimeAsync(WINDOW_MS);

		expect(swept()).toEqual(["a"]);
		expect(log.info).not.toHaveBeenCalled();
	});
});
