import { beforeEach, describe, expect, it } from "vitest";
import { deferred, settle } from "../test/engine-fixtures.js";
import { SweepSlots } from "./sweep-slots.js";

type Started = {
	space: string;
	urgent: boolean | undefined;
	finish: () => void;
	fail: (error: Error) => void;
};

let started: Started[];
let paused: boolean;
let slots: SweepSlots;

const startedSpaces = () => {
	return started.map(({ space }) => space);
};

beforeEach(() => {
	started = [];
	paused = false;

	slots = new SweepSlots(
		2,
		async (space, { urgent }) => {
			const gate = deferred();
			let failure: Error | null = null;

			started.push({
				space,
				urgent,
				finish: gate.resolve,
				fail: (error) => {
					failure = error;
					gate.resolve();
				},
			});

			await gate.promise;

			if (failure) throw failure;
		},
		() => paused,
	);
});

describe("sweep slots", () => {
	it("runs no more sweeps at once than the limit", async () => {
		for (const space of ["a", "b", "c", "d"]) void slots.run(space, {});

		expect(startedSpaces()).toEqual(["a", "b"]);

		started[0]?.finish();
		await settle();

		expect(startedSpaces()).toEqual(["a", "b", "c"]);
	});

	it("frees the slot of a sweep that fails", async () => {
		const failing = slots.run("a", {});

		void slots.run("b", {});

		const waiting = slots.run("c", {});

		started[0]?.fail(new Error("the PDS is down"));

		await expect(failing).rejects.toThrow("the PDS is down");
		expect(startedSpaces()).toEqual(["a", "b", "c"]);

		started[2]?.finish();

		await expect(waiting).resolves.toBeUndefined();
	});

	it("passes on the failure of a sweep that had to wait", async () => {
		void slots.run("a", {});
		void slots.run("b", {});

		const waiting = slots.run("c", {});

		started[0]?.finish();
		await settle();
		started[2]?.fail(new Error("the PDS is down"));

		await expect(waiting).rejects.toThrow("the PDS is down");
	});

	it("merges requests for a waiting space and keeps the urgent one", async () => {
		void slots.run("a", {});
		void slots.run("b", {});
		void slots.run("c", {});
		void slots.run("c", { urgent: true });
		void slots.run("c", {});

		started[0]?.finish();
		started[1]?.finish();
		await settle();

		expect(startedSpaces()).toEqual(["a", "b", "c"]);
		expect(started[2]?.urgent).toBe(true);
	});

	it("drops waiting sweeps once the engine pauses", async () => {
		void slots.run("a", {});
		void slots.run("b", {});

		const waiting = slots.run("c", {});

		paused = true;
		started[0]?.finish();

		await expect(waiting).resolves.toBeUndefined();
		expect(startedSpaces()).toEqual(["a", "b"]);
	});
});
