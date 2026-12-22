import { describe, expect, it } from "vitest";
import { KeyedWorkQueue } from "./queue.js";

const deferred = () => {
	let resolve: () => void = () => {
		return undefined;
	};

	const promise = new Promise<void>((settle) => {
		resolve = settle;
	});

	return { promise, resolve };
};

describe("KeyedWorkQueue", () => {
	it("runs a key once and settles idle", async () => {
		const runs: string[] = [];
		const queue = new KeyedWorkQueue(async (key) => void runs.push(key), { concurrency: 2 });

		queue.push("a");
		await queue.onIdle();

		expect(runs).toEqual(["a"]);
	});

	it("re-runs a key that was pushed while it was running", async () => {
		const runs: string[] = [];
		const gate = deferred();

		const queue = new KeyedWorkQueue(
			async (key) => {
				runs.push(key);

				if (runs.length === 1) await gate.promise;
			},
			{ concurrency: 2 },
		);

		queue.push("a");
		await Promise.resolve();
		await Promise.resolve();
		queue.push("a");
		gate.resolve();
		await queue.onIdle();

		expect(runs).toEqual(["a", "a"]);
	});

	it("never overlaps two runs of the same key", async () => {
		let running = 0;
		let overlapped = false;

		const queue = new KeyedWorkQueue(
			async () => {
				running += 1;

				if (running > 1) overlapped = true;

				await new Promise((resolve) => setTimeout(resolve, 5));
				running -= 1;
			},
			{ concurrency: 4 },
		);

		queue.push("a");
		queue.push("a");
		queue.push("a");
		await queue.onIdle();

		expect(overlapped).toBe(false);
	});

	it("collapses several pushes during one run into a single re-run", async () => {
		const runs: string[] = [];
		const gate = deferred();

		const queue = new KeyedWorkQueue(
			async (key) => {
				runs.push(key);

				if (runs.length === 1) await gate.promise;
			},
			{ concurrency: 2 },
		);

		queue.push("a");
		await Promise.resolve();
		await Promise.resolve();
		queue.push("a");
		queue.push("a");
		queue.push("a");
		gate.resolve();
		await queue.onIdle();

		expect(runs).toEqual(["a", "a"]);
	});

	it("keeps onIdle pending until the coalesced re-run finishes", async () => {
		const order: string[] = [];
		const gate = deferred();

		const queue = new KeyedWorkQueue(
			async () => {
				const attempt = order.filter((entry) => entry.startsWith("run")).length + 1;

				order.push(`run${attempt}`);

				if (attempt === 1) await gate.promise;
			},
			{ concurrency: 2 },
		);

		queue.push("a");
		await Promise.resolve();
		await Promise.resolve();
		queue.push("a");

		const idle = queue.onIdle().then(() => void order.push("idle"));

		gate.resolve();
		await idle;

		expect(order).toEqual(["run1", "run2", "idle"]);
	});

	it("forgets a key that was pushed while running once the queue stops", async () => {
		const runs: string[] = [];
		const gate = deferred();

		const queue = new KeyedWorkQueue(
			async (key) => {
				runs.push(key);

				if (runs.length === 1) await gate.promise;
			},
			{ concurrency: 2 },
		);

		queue.push("a");
		await Promise.resolve();
		await Promise.resolve();
		queue.push("a");
		queue.stop();
		gate.resolve();
		await new Promise((resolve) => setTimeout(resolve, 5));

		expect(runs).toEqual(["a"]);
	});

	it("reports an error without losing the rest of the queue", async () => {
		const failures: string[] = [];
		const runs: string[] = [];

		const queue = new KeyedWorkQueue(
			async (key) => {
				runs.push(key);

				if (key === "a") throw new Error("boom");
			},
			{ concurrency: 1, onError: (key) => void failures.push(key) },
		);

		queue.push("a");
		queue.push("b");
		await queue.onIdle();

		expect(failures).toEqual(["a"]);
		expect(runs).toEqual(["a", "b"]);
	});

	it("runs distinct keys up to the concurrency limit", async () => {
		let running = 0;
		let peak = 0;

		const queue = new KeyedWorkQueue(
			async () => {
				running += 1;
				peak = Math.max(peak, running);
				await new Promise((resolve) => setTimeout(resolve, 5));
				running -= 1;
			},
			{ concurrency: 2 },
		);

		queue.pushAll(["a", "b", "c", "d"]);
		await queue.onIdle();

		expect(peak).toBe(2);
	});

	it("runs an urgent key before keys that were waiting in the normal lane", async () => {
		const runs: string[] = [];
		const gate = deferred();

		const queue = new KeyedWorkQueue(
			async (key) => {
				runs.push(key);

				if (key === "first") await gate.promise;
			},
			{ concurrency: 1 },
		);

		queue.push("first");
		await Promise.resolve();
		await Promise.resolve();
		queue.pushAll(["a", "b"]);
		queue.push("live", { urgent: true });
		gate.resolve();
		await queue.onIdle();

		expect(runs).toEqual(["first", "live", "a", "b"]);
	});

	it("runs keys pushed together as urgent before the normal lane", async () => {
		const runs: string[] = [];
		const gate = deferred();

		const queue = new KeyedWorkQueue(
			async (key) => {
				runs.push(key);

				if (key === "first") await gate.promise;
			},
			{ concurrency: 1 },
		);

		queue.push("first");
		await Promise.resolve();
		await Promise.resolve();
		queue.pushAll(["a", "b"]);
		queue.pushAll(["x", "y"], { urgent: true });
		gate.resolve();
		await queue.onIdle();

		expect(runs).toEqual(["first", "x", "y", "a", "b"]);
	});

	it("promotes a key already waiting in the normal lane when it is pushed as urgent", async () => {
		const runs: string[] = [];
		const gate = deferred();

		const queue = new KeyedWorkQueue(
			async (key) => {
				runs.push(key);

				if (key === "first") await gate.promise;
			},
			{ concurrency: 1 },
		);

		queue.push("first");
		await Promise.resolve();
		await Promise.resolve();
		queue.pushAll(["a", "b", "c"]);
		queue.push("c", { urgent: true });
		gate.resolve();
		await queue.onIdle();

		expect(runs).toEqual(["first", "c", "a", "b"]);
	});

	it("runs promoted keys once each, in the order they were promoted", async () => {
		const runs: string[] = [];
		const gate = deferred();

		const queue = new KeyedWorkQueue(
			async (key) => {
				runs.push(key);

				if (key === "first") await gate.promise;
			},
			{ concurrency: 1 },
		);

		queue.push("first");
		await Promise.resolve();
		await Promise.resolve();
		queue.pushAll(["a", "b", "c", "d"]);
		queue.push("c", { urgent: true });
		queue.push("a", { urgent: true });
		queue.push("c", { urgent: true });
		queue.push("a");

		expect(queue.stats.pending).toBe(4);

		gate.resolve();
		await queue.onIdle();

		expect(runs).toEqual(["first", "c", "a", "b", "d"]);
	});

	it("keeps the order of keys pushed after the queue ran empty or stopped", async () => {
		const runs: string[] = [];
		const queue = new KeyedWorkQueue(async (key) => void runs.push(key), { concurrency: 1 });

		queue.pushAll(["a", "b"]);
		await queue.onIdle();
		queue.pushAll(["b", "a"]);
		await queue.onIdle();
		queue.pushAll(["c", "d"]);
		queue.stop();
		queue.resume();
		queue.pushAll(["d", "a"]);
		await queue.onIdle();

		expect(runs).toEqual(["a", "b", "b", "a", "d", "a"]);
	});

	it("re-runs a running key in the urgent lane when it was pushed as urgent", async () => {
		const runs: string[] = [];
		const gate = deferred();

		const queue = new KeyedWorkQueue(
			async (key) => {
				runs.push(key);

				if (runs.length === 1) await gate.promise;
			},
			{ concurrency: 1 },
		);

		queue.push("a");
		await Promise.resolve();
		await Promise.resolve();
		queue.push("b");
		queue.push("a", { urgent: true });
		gate.resolve();
		await queue.onIdle();

		expect(runs).toEqual(["a", "a", "b"]);
	});

	it("counts both lanes as pending", () => {
		const queue = new KeyedWorkQueue(async () => undefined, { concurrency: 1 });

		queue.push("a");
		queue.push("b", { urgent: true });

		expect(queue.stats.pending).toBe(2);
	});

	describe("background keys", () => {
		const heldQueue = (concurrency: number) => {
			const started: string[] = [];
			const gate = deferred();

			const queue = new KeyedWorkQueue(
				async (key) => {
					started.push(key);
					await gate.promise;
				},
				{ concurrency },
			);

			return { queue, started, release: gate.resolve };
		};

		const settle = () => {
			return new Promise((resolve) => setTimeout(resolve, 0));
		};

		it("use a quarter of the slots and leave the rest to other keys", async () => {
			const { queue, started, release } = heldQueue(8);

			queue.pushAllInBackground(["a", "b", "c", "d"]);
			await settle();

			expect(started).toEqual(["a", "b"]);

			queue.push("live", { urgent: true });
			queue.push("normal");
			await settle();

			expect(started).toEqual(["a", "b", "live", "normal"]);
			expect(queue.stats).toEqual({ pending: 2, running: 4, dirty: 0 });

			release();
			await queue.onIdle();

			expect(started).toEqual(["a", "b", "live", "normal", "c", "d"]);
		});

		it("still run one at a time when there is a single slot", async () => {
			const { queue, started, release } = heldQueue(1);

			queue.pushAllInBackground(["a", "b"]);
			release();
			await queue.onIdle();

			expect(started).toEqual(["a", "b"]);
		});

		it("run once, ahead of the limit, when they are pushed again as normal or urgent", async () => {
			const { queue, started, release } = heldQueue(4);

			queue.pushAllInBackground(["a", "b", "c"]);
			await settle();
			queue.push("c", { urgent: true });
			queue.push("b");
			queue.pushAllInBackground(["a", "b", "c"]);
			await settle();

			expect(started).toEqual(["a", "c", "b"]);

			release();
			await queue.onIdle();

			expect(started).toEqual(["a", "c", "b"]);
		});

		it("are forgotten when the queue stops", async () => {
			const { queue, started, release } = heldQueue(4);

			queue.pushAllInBackground(["a", "b"]);
			await settle();
			queue.stop();
			release();
			await queue.onIdle();

			expect(started).toEqual(["a"]);
		});
	});
});
