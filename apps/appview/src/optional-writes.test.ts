import { describe, expect, it, vi } from "vitest";
import { createOptionalWrites } from "./optional-writes.js";

const setup = () => {
	const clock = { now: 1_000 };
	const log = { info: vi.fn(), warn: vi.fn() };
	const writes = createOptionalWrites({ log, now: () => clock.now });

	return { clock, log, writes };
};

const connectionLost = () => {
	const cause = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });

	return new Error("Failed query", { cause });
};

describe("createOptionalWrites", () => {
	it("skips writes for a while after the primary drops a connection", async () => {
		const { clock, log, writes } = setup();
		const write = vi.fn(async () => {});

		await expect(writes.run(() => Promise.reject(connectionLost()))).rejects.toThrow(
			"Failed query",
		);

		expect(await writes.run(write)).toBe(false);
		expect(await writes.run(write)).toBe(false);
		expect(write).not.toHaveBeenCalled();
		expect(log.warn).toHaveBeenCalledExactlyOnceWith({}, "optionalWrites.paused");

		clock.now += 30_000;

		expect(await writes.run(write)).toBe(true);
		expect(log.info).toHaveBeenCalledExactlyOnceWith({ skipped: 2 }, "optionalWrites.resumed");
	});

	it("skips new writes while an earlier one hangs", async () => {
		const { clock, writes } = setup();
		const write = vi.fn(async () => {});

		let finish: () => void = () => {};

		const hanging = writes.run(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);

		expect(await writes.run(write)).toBe(true);

		clock.now += 2_000;

		expect(await writes.run(write)).toBe(false);

		finish();

		expect(await hanging).toBe(true);
		expect(await writes.run(write)).toBe(true);
	});

	it("pauses after a write that fails slowly, such as a full pool", async () => {
		const { clock, writes } = setup();

		const waiting = writes.run(async () => {
			clock.now += 10_000;

			throw new Error("timeout exceeded when trying to connect");
		});

		await expect(waiting).rejects.toThrow("timeout exceeded");
		expect(await writes.run(async () => {})).toBe(false);
	});

	it("keeps writing after a query the database rejects", async () => {
		const { writes } = setup();

		await expect(writes.run(() => Promise.reject(new Error("invalid input")))).rejects.toThrow();
		expect(await writes.run(async () => {})).toBe(true);
	});
});
