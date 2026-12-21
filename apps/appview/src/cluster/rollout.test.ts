import { describe, expect, it, vi } from "vitest";
import type { AnsibleRunner, PlaybookRun } from "./ansible.js";
import { createHandover } from "./handover.js";
import type { NodeRow } from "./registry.js";
import { createRollout, type RolloutDeps, rolloutOrder } from "./rollout.js";

const NOW = Date.parse("2026-11-10T12:00:00Z");

const row = (id: string, overrides: Partial<NodeRow> = {}): NodeRow => {
	return {
		id,
		region: "eu",
		roles: ["api"],
		publicUrl: `https://${id}.nodes.test`,
		tailnetUrl: `http://${id}.tail:3100`,
		version: "1.0.0",
		state: "active",
		connections: 0,
		activeCalls: 0,
		heartbeatAt: new Date(NOW).toISOString(),
		drainDeadline: null,
		...overrides,
	};
};

const setup = (nodes: NodeRow[], overrides: Partial<RolloutDeps> = {}) => {
	const table = new Map(nodes.map((node) => [node.id, node]));
	let paused = false;
	let clock = NOW;
	const runs: PlaybookRun[] = [];

	const ansible: AnsibleRunner = {
		busy: false,
		run: async (run) => {
			runs.push(run);

			const id = run.host.replace(".tail", "");
			const node = table.get(id);

			if (node && !run.vars.pull_only && !run.vars.detach) {
				table.set(id, {
					...node,
					version: "2.0.0",
					state: "active",
					heartbeatAt: new Date(clock + 1_000).toISOString(),
				});
			}

			return { ok: true, code: 0, tail: [] };
		},
	};

	const send = vi.fn(() => true);

	const deps: RolloutDeps = {
		registry: {
			list: async () => [...table.values()],
			node: async (id) => table.get(id) ?? null,
			mayLeave: async () => ({ allowed: true }),
			rolloutPaused: async () => paused,
			pauseRollout: async () => {
				paused = true;
			},
		},
		self: "hel-1",
		image: "ghcr.io/colibri-social/api:stable",
		stackDir: "/srv/colibri",
		drainMinutes: 120,
		resolve: async () => ({
			digest: "sha256:new",
			version: "2.0.0",
			migrations: 42,
			pinned: "ghcr.io/colibri-social/api@sha256:new",
		}),
		appliedMigrations: async () => 42,
		ansible,
		send,
		drained: async () => true,
		active: () => true,
		log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
		now: () => clock,
		sleep: async (ms) => {
			clock += ms;
		},
		pollMs: 60_000,
		...overrides,
	};

	return { deps, table, runs, send, paused: () => paused };
};

describe("rolloutOrder", () => {
	it("updates sub nodes first, then the failover node, then the main node", () => {
		const order = rolloutOrder(
			[
				row("hel-1", { roles: ["main", "api"] }),
				row("fsn-1", { roles: ["failover", "api"] }),
				row("us-1"),
				row("eu-2"),
			],
			"hel-1",
		);

		expect(order.map((node) => node.id)).toEqual(["eu-2", "us-1", "fsn-1", "hel-1"]);
	});

	it("puts the main node first when asked", () => {
		const order = rolloutOrder(
			[
				row("hel-1", { roles: ["main", "api"] }),
				row("fsn-1", { roles: ["failover", "api"] }),
				row("eu-2"),
			],
			"hel-1",
			{ mainFirst: true },
		);

		expect(order.map((node) => node.id)).toEqual(["hel-1", "eu-2", "fsn-1"]);
	});
});

describe("createRollout", () => {
	it("pulls, drains and restarts each node, then restarts the main node detached", async () => {
		const { deps, runs, send } = setup([
			row("hel-1", { roles: ["main", "api"] }),
			row("fsn-1", { roles: ["failover", "api"] }),
			row("eu-2"),
		]);

		const rollout = createRollout(deps);

		expect(await rollout.tick()).toBe("restarting");

		expect(runs.map((run) => [run.host, run.vars])).toEqual([
			["eu-2.tail", { image: "ghcr.io/colibri-social/api@sha256:new", pull_only: true }],
			["eu-2.tail", { image: "ghcr.io/colibri-social/api@sha256:new" }],
			["fsn-1.tail", { image: "ghcr.io/colibri-social/api@sha256:new", pull_only: true }],
			["fsn-1.tail", { image: "ghcr.io/colibri-social/api@sha256:new" }],
			[
				"hel-1.tail",
				{ image: "ghcr.io/colibri-social/api@sha256:new", detach: true, stack_dir: "/srv/colibri" },
			],
		]);

		expect(send).toHaveBeenCalledWith("eu-2", { t: "drain", mode: "update" });
		expect(await rollout.tick()).toBe("busy");
	});

	it("hands main to the updated failover node before the main node restarts", async () => {
		const { deps, runs } = setup([
			row("hel-1", { roles: ["main", "api"] }),
			row("fsn-1", { roles: ["failover", "api"] }),
		]);

		const yieldMain = vi.fn(async () => true);

		deps.yieldMain = yieldMain;

		expect(await createRollout(deps).tick()).toBe("handedOver");
		expect(yieldMain).toHaveBeenCalledWith("fsn-1");

		expect(runs.map((run) => [run.host, run.vars])).toEqual([
			["fsn-1.tail", { image: "ghcr.io/colibri-social/api@sha256:new", pull_only: true }],
			["fsn-1.tail", { image: "ghcr.io/colibri-social/api@sha256:new" }],
			[
				"hel-1.tail",
				{
					image: "ghcr.io/colibri-social/api@sha256:new",
					pull_only: true,
					stack_dir: "/srv/colibri",
				},
			],
			[
				"hel-1.tail",
				{
					image: "ghcr.io/colibri-social/api@sha256:new",
					detach: true,
					stack_dir: "/srv/colibri",
					restart_postgres: false,
				},
			],
		]);
	});

	it("restarts the main node in place while it holds the Postgres primary", async () => {
		const { deps, runs } = setup([
			row("hel-1", { roles: ["main", "api"] }),
			row("fsn-1", { roles: ["failover", "api"], version: "2.0.0" }),
		]);

		const yieldMain = vi.fn(async () => true);

		deps.yieldMain = yieldMain;
		deps.holdsPrimary = async (node) => node.id === "hel-1";

		expect(await createRollout(deps).tick()).toBe("restarting");
		expect(yieldMain).not.toHaveBeenCalled();
		expect(runs.at(-1)?.vars).toMatchObject({ detach: true });
		expect(runs.at(-1)?.vars).not.toHaveProperty("restart_postgres");
	});

	it("hands main to a node that holds the Postgres primary", async () => {
		const { deps } = setup([
			row("hel-1", { roles: ["main", "api"] }),
			row("fsn-1", { roles: ["failover", "api"], version: "2.0.0" }),
		]);

		const yieldMain = vi.fn(async () => true);

		deps.yieldMain = yieldMain;
		deps.holdsPrimary = async (node) => node.id === "fsn-1";

		expect(await createRollout(deps).tick()).toBe("handedOver");
		expect(yieldMain).toHaveBeenCalledWith("fsn-1");
	});

	it("restarts the main node in place when the primary check fails", async () => {
		const { deps } = setup([
			row("hel-1", { roles: ["main", "api"] }),
			row("fsn-1", { roles: ["failover", "api"], version: "2.0.0" }),
		]);

		const yieldMain = vi.fn(async () => true);

		deps.yieldMain = yieldMain;

		deps.holdsPrimary = async () => {
			throw new Error("connection refused");
		};

		expect(await createRollout(deps).tick()).toBe("restarting");
		expect(yieldMain).not.toHaveBeenCalled();
	});

	it("pauses instead of restarting the main node when the failover node doesn't take over", async () => {
		const { deps, runs, paused } = setup([
			row("hel-1", { roles: ["main", "api"] }),
			row("fsn-1", { roles: ["failover", "api"], version: "2.0.0" }),
		]);

		deps.yieldMain = vi.fn(async () => false);

		expect(await createRollout(deps).tick()).toBe("failed");
		expect(paused()).toBe(true);
		expect(runs.some((run) => run.vars.detach)).toBe(false);
	});

	it("restarts the main node in place without a node to take over", async () => {
		const { deps, runs } = setup([row("hel-1", { roles: ["main", "api"] }), row("eu-2")]);
		const yieldMain = vi.fn(async () => true);

		deps.yieldMain = yieldMain;

		expect(await createRollout(deps).tick()).toBe("restarting");
		expect(yieldMain).not.toHaveBeenCalled();
		expect(runs.at(-1)?.vars).toMatchObject({ detach: true });
	});

	it("restarts only the main node when the release brings new migrations", async () => {
		const { deps, runs, send } = setup(
			[
				row("hel-1", { roles: ["main", "api"] }),
				row("fsn-1", { roles: ["failover", "api"] }),
				row("eu-2"),
			],
			{ appliedMigrations: async () => 41 },
		);

		expect(await createRollout(deps).tick()).toBe("restarting");
		expect(runs.map((run) => run.host)).toEqual(["hel-1.tail"]);
		expect(runs[0]?.vars).toMatchObject({ detach: true });
		expect(send).not.toHaveBeenCalled();
	});

	it("goes main first when the image has no migration label", async () => {
		const { deps, runs } = setup([row("hel-1", { roles: ["main", "api"] }), row("eu-2")], {
			resolve: async () => ({
				digest: "sha256:new",
				version: "2.0.0",
				migrations: null,
				pinned: "ghcr.io/colibri-social/api@sha256:new",
			}),
		});

		expect(await createRollout(deps).tick()).toBe("restarting");
		expect(runs.map((run) => run.host)).toEqual(["hel-1.tail"]);
	});

	it("updates the other nodes once the updated main node has migrated", async () => {
		const { deps, runs } = setup([
			row("hel-1", { roles: ["main", "api"], version: "2.0.0" }),
			row("eu-2"),
		]);

		expect(await createRollout(deps).tick()).toBe("updated");
		expect(runs.map((run) => run.host)).toEqual(["eu-2.tail", "eu-2.tail"]);
	});

	it("holds the other nodes while the updated main node hasn't migrated", async () => {
		const { deps, runs } = setup(
			[row("hel-1", { roles: ["main", "api"], version: "2.0.0" }), row("eu-2")],
			{ appliedMigrations: async () => 41 },
		);

		expect(await createRollout(deps).tick()).toBe("waiting");
		expect(runs).toEqual([]);

		expect(deps.log.warn).toHaveBeenCalledWith(
			{ version: "2.0.0", migrations: 42, applied: 41 },
			"rollout.waitingForMigrations",
		);
	});

	it("does nothing when every node runs the stable version", async () => {
		const { deps, runs } = setup([row("hel-1", { version: "2.0.0" })]);

		expect(await createRollout(deps).tick()).toBe("current");
		expect(runs).toEqual([]);
	});

	it("restarts every node on the stable version when asked to restart them all", async () => {
		const { deps, runs } = setup([
			row("hel-1", { roles: ["main", "api"], version: "2.0.0" }),
			row("eu-2", { version: "2.0.0" }),
		]);

		expect(await createRollout(deps).tick({ restartAll: true })).toBe("restarting");

		expect(runs.map((run) => [run.host, run.vars.pull_only === true])).toEqual([
			["eu-2.tail", true],
			["eu-2.tail", false],
			["hel-1.tail", false],
		]);
	});

	it("skips parked and silent nodes", async () => {
		const { deps, runs } = setup([
			row("hel-1", { version: "2.0.0" }),
			row("eu-2", { state: "maintenance" }),
			row("eu-3", { heartbeatAt: new Date(NOW - 10 * 60_000).toISOString() }),
		]);

		expect(await createRollout(deps).tick()).toBe("current");
		expect(runs).toEqual([]);
	});

	it("drains with the given grace and stops the main node after it when forced", async () => {
		const { deps, runs, send } = setup([row("hel-1", { roles: ["main", "api"] }), row("eu-2")]);
		const drained = vi.fn(async () => true);

		deps.drained = drained;

		expect(await createRollout(deps).tick({ graceMinutes: 2 })).toBe("restarting");
		expect(send).toHaveBeenCalledWith("eu-2", { t: "drain", mode: "update", graceMinutes: 2 });
		expect(drained).toHaveBeenCalledWith("eu-2", 2 * 60_000 + 10 * 60_000);

		expect(runs.at(-1)?.vars).toEqual({
			image: "ghcr.io/colibri-social/api@sha256:new",
			detach: true,
			stack_dir: "/srv/colibri",
			stop_timeout: 120,
		});
	});

	it("shortens the current drain and the ones after it when hurried", async () => {
		const { deps, runs, send } = setup([
			row("hel-1", { roles: ["main", "api"] }),
			row("eu-2"),
			row("eu-3"),
		]);

		let release: (done: boolean) => void = () => {};
		let draining: () => void = () => {};

		const started = new Promise<void>((resolve) => {
			draining = resolve;
		});

		deps.drained = vi.fn((id: string) => {
			if (id !== "eu-2") return Promise.resolve(true);

			draining();

			return new Promise<boolean>((resolve) => {
				release = resolve;
			});
		});

		const rollout = createRollout(deps);
		const outcome = rollout.tick();

		await started;
		rollout.hurry(2);
		release(true);

		expect(await outcome).toBe("restarting");
		expect(send).toHaveBeenNthCalledWith(1, "eu-2", { t: "drain", mode: "update" });

		expect(send).toHaveBeenNthCalledWith(2, "eu-2", {
			t: "drain",
			mode: "update",
			graceMinutes: 2,
		});

		expect(send).toHaveBeenNthCalledWith(3, "eu-3", {
			t: "drain",
			mode: "update",
			graceMinutes: 2,
		});

		expect(runs.at(-1)?.vars).toMatchObject({ stop_timeout: 120 });
	});

	it("ignores a hurry while no rollout runs", () => {
		const { deps, send } = setup([row("hel-1")]);

		createRollout(deps).hurry(2);

		expect(send).not.toHaveBeenCalled();
	});

	it("keeps retrying a node that quorum holds back when forced, then gives up", async () => {
		const { deps, runs, paused } = setup([row("hel-1", { version: "2.0.0" }), row("eu-2")]);
		let refusals = 2;

		deps.registry.mayLeave = async () =>
			refusals-- > 0 ? { allowed: false, reason: "below the floor" } : { allowed: true };

		expect(await createRollout(deps).tick({ graceMinutes: 1 })).toBe("updated");
		expect(runs.map((run) => run.host)).toEqual(["eu-2.tail", "eu-2.tail"]);

		const stuck = setup([row("hel-1", { version: "2.0.0" }), row("eu-3")]);

		stuck.deps.registry.mayLeave = async () => ({ allowed: false, reason: "below the floor" });

		expect(await createRollout(stuck.deps).tick({ graceMinutes: 1 })).toBe("failed");
		expect(stuck.paused()).toBe(true);
		expect(paused()).toBe(false);
	});

	it("waits for the next tick when quorum doesn't allow the node to leave", async () => {
		const { deps, runs, paused } = setup([row("hel-1", { version: "2.0.0" }), row("eu-2")]);

		deps.registry.mayLeave = async () => ({ allowed: false, reason: "below the floor" });

		expect(await createRollout(deps).tick()).toBe("waiting");
		expect(runs).toEqual([]);
		expect(paused()).toBe(false);
	});

	it("pauses the rollout when a node doesn't finish draining", async () => {
		const { deps, runs, paused } = setup([row("hel-1"), row("eu-2")], {
			drained: async () => false,
		});

		expect(await createRollout(deps).tick()).toBe("failed");
		expect(paused()).toBe(true);
		expect(runs).toHaveLength(1);
	});

	it("pauses the rollout when a node comes back on the old version", async () => {
		const { deps, table, paused } = setup([row("hel-1"), row("eu-2")]);
		const run = deps.ansible.run;

		deps.ansible = {
			busy: false,
			run: async (playbook) => {
				const result = await run(playbook);

				table.set("eu-2", row("eu-2"));

				return result;
			},
		};

		expect(await createRollout(deps).tick()).toBe("failed");
		expect(paused()).toBe(true);
	});

	it("honors a paused rollout", async () => {
		const { deps, runs } = setup([row("hel-1"), row("eu-2")]);

		await deps.registry.pauseRollout();

		expect(await createRollout(deps).tick()).toBe("paused");
		expect(runs).toEqual([]);
	});

	it("keeps going when the registry can't be reached and reports images without a version", async () => {
		const unreachable = setup([row("eu-2")], {
			resolve: async () => {
				throw new Error("offline");
			},
		});

		expect(await createRollout(unreachable.deps).tick()).toBe("unreachable");

		const unversioned = setup([row("eu-2")], {
			resolve: async () => ({ digest: "sha256:x", version: null, migrations: null, pinned: "x" }),
		});

		expect(await createRollout(unversioned.deps).tick()).toBe("unversioned");
	});

	it("waits with the link history when the main node has no control link to the node", async () => {
		const linkedAt = NOW - 60 * 60_000;
		const unlinkedAt = NOW - 30 * 60_000;

		const { deps, runs, paused } = setup([row("hel-1", { version: "2.0.0" }), row("stl-1")], {
			send: vi.fn(() => false),
			linkState: () => ({ linkedAt, unlinkedAt, linked: ["fsn-1"] }),
		});

		expect(await createRollout(deps).tick()).toBe("waiting");
		expect(runs.map((run) => run.vars.pull_only)).toEqual([true]);
		expect(paused()).toBe(false);

		expect(deps.log.info).toHaveBeenCalledWith(
			{
				node: "stl-1",
				heartbeatAt: new Date(NOW).toISOString(),
				heartbeatFresh: true,
				linkedAt: new Date(linkedAt).toISOString(),
				unlinkedAt: new Date(unlinkedAt).toISOString(),
				linked: ["fsn-1"],
			},
			"rollout.waitingForLink",
		);
	});

	it("names the missing link when a forced rollout gives up on a node", async () => {
		const { deps, paused } = setup([row("hel-1", { version: "2.0.0" }), row("stl-1")], {
			send: vi.fn(() => false),
		});

		expect(await createRollout(deps).tick({ graceMinutes: 1 })).toBe("failed");
		expect(paused()).toBe(true);

		expect(deps.log.error).toHaveBeenCalledWith(
			{
				node: "stl-1",
				version: "2.0.0",
				reason: "stl-1 had no control link to the main node",
			},
			"rollout.paused",
		);

		const quorum = setup([row("hel-1", { version: "2.0.0" }), row("eu-3")]);

		quorum.deps.registry.mayLeave = async () => ({ allowed: false, reason: "below the floor" });

		expect(await createRollout(quorum.deps).tick({ graceMinutes: 1 })).toBe("failed");

		expect(quorum.deps.log.error).toHaveBeenCalledWith(
			expect.objectContaining({ reason: "eu-3 couldn't leave without breaking the quorum" }),
			"rollout.paused",
		);
	});

	it("stays idle while the node isn't main or is draining", async () => {
		const { deps, runs } = setup([row("eu-2")], { active: () => false });

		expect(await createRollout(deps).tick()).toBe("busy");
		expect(runs).toEqual([]);
	});

	it("reports a failed migration count and leaves the nodes alone", async () => {
		const failure = new Error("connection refused");

		const { deps, runs, paused } = setup(
			[row("hel-1", { roles: ["main", "api"], version: "2.0.0" }), row("eu-2")],
			{
				appliedMigrations: async () => {
					throw failure;
				},
			},
		);

		expect(await createRollout(deps).tick()).toBe("migrationsUnknown");
		expect(runs).toEqual([]);
		expect(paused()).toBe(false);

		expect(deps.log.error).toHaveBeenCalledWith(
			{ err: failure, version: "2.0.0" },
			"rollout.migrationCountFailed",
		);
	});
});

describe("a release with migrations while the failover node holds main", () => {
	it("hands main back to the updated main node, which then updates the other nodes", async () => {
		let applied = 41;
		let holder = "hel-1";

		const { deps, table, runs } = setup(
			[
				row("hel-1", { roles: ["main", "api"] }),
				row("fsn-1", { roles: ["failover", "api"] }),
				row("eu-2"),
			],
			{
				appliedMigrations: async () => applied,
				active: () => holder === "hel-1",
				yieldMain: vi.fn(async () => true),
			},
		);

		const now = deps.now ?? Date.now;

		const heartbeat = () => {
			for (const [id, node] of table) {
				table.set(id, { ...node, heartbeatAt: new Date(now()).toISOString() });
			}
		};

		const advance = async (ms: number) => {
			await deps.sleep?.(ms);
			heartbeat();
		};

		expect(await createRollout(deps).tick()).toBe("restarting");
		expect(runs.map((run) => run.host)).toEqual(["hel-1.tail"]);
		expect(deps.yieldMain).not.toHaveBeenCalled();

		holder = "fsn-1";
		table.set("hel-1", { ...row("hel-1", { roles: ["main", "api"] }), version: "2.0.0" });
		applied = 42;
		heartbeat();

		const yieldMain = vi.fn(async (target: string) => {
			holder = target;

			return true;
		});

		const failoverHandover = createHandover({
			registry: { list: async () => [...table.values()] },
			self: "fsn-1",
			version: "1.0.0",
			yieldMain,
			busy: () => false,
			log: { info: vi.fn(), warn: vi.fn() },
			now,
			stableMs: 120_000,
		});

		expect(await failoverHandover.tick()).toBe("waiting");

		await advance(60_000);

		expect(await failoverHandover.tick()).toBe("waiting");

		await advance(60_000);

		expect(await failoverHandover.tick()).toBe("handedBack");
		expect(yieldMain).toHaveBeenCalledWith("hel-1");
		expect(holder).toBe("hel-1");

		runs.length = 0;

		expect(await createRollout(deps).tick()).toBe("updated");

		expect(runs.map((run) => run.host)).toEqual([
			"eu-2.tail",
			"eu-2.tail",
			"fsn-1.tail",
			"fsn-1.tail",
		]);

		expect([...table.values()].map((node) => [node.id, node.version])).toEqual([
			["hel-1", "2.0.0"],
			["fsn-1", "2.0.0"],
			["eu-2", "2.0.0"],
		]);
	});
});
