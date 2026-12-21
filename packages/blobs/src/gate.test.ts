import { describe, expect, it } from "vitest";
import { createGate } from "./gate.js";

describe("createGate", () => {
	it("runs at most the limit at once and finishes every job", async () => {
		const gate = createGate(2);
		let active = 0;
		let peak = 0;

		const job = async (value: number) => {
			active += 1;
			peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, 5));
			active -= 1;

			return value;
		};

		const results = await Promise.all([1, 2, 3, 4, 5].map((value) => gate.run(() => job(value))));

		expect(results).toEqual([1, 2, 3, 4, 5]);
		expect(peak).toBe(2);
	});

	it("lets more jobs start when the limit grows and fewer once it shrinks", async () => {
		const gate = createGate(1);
		const releases: (() => void)[] = [];
		let active = 0;
		let peak = 0;

		const job = () => {
			return gate.run(async () => {
				active += 1;
				peak = Math.max(peak, active);
				await new Promise<void>((resolve) => releases.push(resolve));
				active -= 1;
			});
		};

		const first = [job(), job(), job()];

		await Promise.resolve();
		expect(active).toBe(1);

		gate.resize(3);
		await Promise.resolve();
		expect(active).toBe(3);

		gate.resize(1);

		for (const release of releases.splice(0)) release();

		await Promise.all(first);

		peak = 0;

		const second = [job(), job()];

		await Promise.resolve();
		expect(active).toBe(1);

		releases.shift()?.();
		await new Promise((resolve) => setTimeout(resolve, 0));
		releases.shift()?.();
		await Promise.all(second);
		expect(peak).toBe(1);
	});

	it("frees its slot when a job fails", async () => {
		const gate = createGate(1);

		await expect(gate.run(() => Promise.reject(new Error("broken")))).rejects.toThrow("broken");
		await expect(gate.run(async () => "next")).resolves.toBe("next");
	});
});
