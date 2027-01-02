import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaybookRun } from "./ansible.js";
import { clusterBusy, handleOrder, type OrderDeps, startAlloyOnJoin } from "./orders.js";
import { createRegistry } from "./registry.js";

let database: TestDatabase;
let deps: OrderDeps & { send: ReturnType<typeof vi.fn> };

const register = (id: string) => {
	return deps.registry.register(
		{ id, region: "eu", roles: ["api"] },
		{ publicUrl: `https://${id}.test`, tailnetUrl: `http://${id}:3100`, version: "1" },
	);
};

beforeEach(async () => {
	database = await openTestDatabase();
	deps = { registry: createRegistry(database), self: "eu-1", send: vi.fn(() => true) };

	for (const id of ["eu-1", "eu-2", "eu-3"]) {
		await register(id);
	}
});

afterEach(async () => {
	await database.destroy();
});

describe("shutdown orders", () => {
	it("drains a node when the rest keep quorum", async () => {
		const result = await handleOrder(deps, {
			kind: "shutdown",
			id: "o1",
			node: "eu-3",
			mode: "maintenance",
			graceMinutes: 15,
		});

		expect(result).toMatchObject({ id: "o1", ok: true });

		expect(deps.send).toHaveBeenCalledWith("eu-3", {
			t: "drain",
			mode: "maintenance",
			graceMinutes: 15,
		});

		expect((await deps.registry.node("eu-3"))?.state).toBe("draining");
	});

	it("refuses a shutdown that would break quorum unless forced", async () => {
		await deps.registry.setState("eu-3", "draining");

		const refused = await handleOrder(deps, {
			kind: "shutdown",
			id: "o2",
			node: "eu-2",
			mode: "retire",
		});

		expect(refused.ok).toBe(false);
		expect(refused.message).toMatch(/--force/);
		expect(deps.send).not.toHaveBeenCalled();

		const forced = await handleOrder(deps, {
			kind: "shutdown",
			id: "o3",
			node: "eu-2",
			mode: "retire",
			force: true,
		});

		expect(forced.ok).toBe(true);
	});

	it("refuses to shut down the main node itself", async () => {
		const result = await handleOrder(deps, {
			kind: "shutdown",
			id: "o4",
			node: "eu-1",
			mode: "maintenance",
			force: true,
		});

		expect(result.ok).toBe(false);
	});

	it("marks a node that is not connected only when forced", async () => {
		deps.send.mockReturnValue(false);

		const refused = await handleOrder(deps, {
			kind: "shutdown",
			id: "o5",
			node: "eu-3",
			mode: "maintenance",
		});

		expect(refused.ok).toBe(false);

		const forced = await handleOrder(deps, {
			kind: "shutdown",
			id: "o6",
			node: "eu-3",
			mode: "maintenance",
			force: true,
		});

		expect(forced.ok).toBe(true);
		expect((await deps.registry.node("eu-3"))?.state).toBe("maintenance");
	});
});

describe("resume orders", () => {
	it("brings a node out of maintenance", async () => {
		await deps.registry.setState("eu-3", "maintenance");

		const result = await handleOrder(deps, { kind: "resume", id: "o7", node: "eu-3" });

		expect(result.ok).toBe(true);
		expect(deps.send).toHaveBeenCalledWith("eu-3", { t: "resume" });
		expect((await deps.registry.node("eu-3"))?.state).toBe("active");
	});

	it("refuses to resume a retired node", async () => {
		await deps.registry.setState("eu-3", "retired");

		expect((await handleOrder(deps, { kind: "resume", id: "o8", node: "eu-3" })).ok).toBe(false);
	});
});

describe("Ansible orders", () => {
	const withAnsible = (ok = true) => {
		const run = vi.fn(async (_run: PlaybookRun) => ({
			ok,
			code: ok ? 0 : 2,
			tail: ["fatal: unreachable"],
		}));

		const removeNode = vi.fn(async () => {});
		const background = vi.fn();

		return {
			run,
			removeNode,
			background,
			deps: {
				...deps,
				ansible: { run, busy: false },
				provisioning: {
					missing: (): string[] => [],
					vars: async () => ({ node_id: "eu-4" }),
					removeNode,
				},
				background,
			} satisfies OrderDeps,
		};
	};

	it("starts provisioning in the background and answers at once", async () => {
		const { deps: ansibleDeps, run, background } = withAnsible();

		const result = await handleOrder(ansibleDeps, {
			kind: "provision",
			id: "p1",
			node: "eu-4",
			ip: "203.0.113.7",
			region: "eu",
			roles: ["api"],
			publicUrl: "https://eu-4.test",
			joinToken: "t",
		});

		expect(result.ok).toBe(true);

		expect(run).toHaveBeenCalledWith({
			playbook: "bootstrap",
			host: "203.0.113.7",
			vars: { node_id: "eu-4" },
		});

		expect(background).toHaveBeenCalled();
	});

	it("refuses to provision without the main node's secrets", async () => {
		const { deps: ansibleDeps } = withAnsible();

		ansibleDeps.provisioning.missing = () => ["TAILSCALE_AUTH_KEY"];

		const result = await handleOrder(ansibleDeps, {
			kind: "provision",
			id: "p2",
			node: "eu-4",
			ip: "203.0.113.7",
			region: "eu",
			roles: ["api"],
			publicUrl: "https://eu-4.test",
			joinToken: "t",
		});

		expect(result).toMatchObject({
			ok: false,
			message: "the main node is missing TAILSCALE_AUTH_KEY",
		});
	});

	it("removes a retired node over the tailnet, then forgets it", async () => {
		const { deps: ansibleDeps, run, removeNode } = withAnsible();

		await deps.registry.setState("eu-3", "retired");

		const result = await handleOrder(ansibleDeps, { kind: "deprovision", id: "d1", node: "eu-3" });

		expect(result.ok).toBe(true);
		expect(run).toHaveBeenCalledWith({ playbook: "remove", host: "eu-3", vars: {} });
		expect(removeNode).toHaveBeenCalledWith("eu-3");
	});

	it("keeps a node whose removal failed unless forced", async () => {
		const { deps: ansibleDeps, removeNode } = withAnsible(false);

		await deps.registry.setState("eu-3", "retired");

		expect(
			(await handleOrder(ansibleDeps, { kind: "deprovision", id: "d2", node: "eu-3" })).ok,
		).toBe(false);

		expect(removeNode).not.toHaveBeenCalled();

		expect(
			(await handleOrder(ansibleDeps, { kind: "deprovision", id: "d3", node: "eu-3", force: true }))
				.ok,
		).toBe(true);
	});

	it("sets the node's DNS record before provisioning", async () => {
		const { deps: ansibleDeps, run } = withAnsible();
		const put = vi.fn(async () => {});

		const result = await handleOrder(
			{ ...ansibleDeps, dns: { put, remove: vi.fn(async () => true) } },
			{
				kind: "provision",
				id: "p3",
				node: "eu-4",
				ip: "203.0.113.7",
				region: "eu",
				roles: ["api"],
				publicUrl: "https://eu-4.test",
				joinToken: "t",
			},
		);

		expect(result.ok).toBe(true);
		expect(put).toHaveBeenCalledWith("eu-4", "eu-4.test", "203.0.113.7");
		expect(run).toHaveBeenCalled();
	});

	it("refuses to provision when the DNS record can't be set", async () => {
		const { deps: ansibleDeps, run } = withAnsible();

		const put = vi.fn(async () => {
			throw new Error("eu-4.test already has a DNS record that Colibri doesn't manage");
		});

		const result = await handleOrder(
			{ ...ansibleDeps, dns: { put, remove: vi.fn(async () => true) } },
			{
				kind: "provision",
				id: "p4",
				node: "eu-4",
				ip: "203.0.113.7",
				region: "eu",
				roles: ["api"],
				publicUrl: "https://eu-4.test",
				joinToken: "t",
			},
		);

		expect(result.ok).toBe(false);
		expect(result.message).toMatch(/doesn't manage/);
		expect(run).not.toHaveBeenCalled();
	});

	it("removes the DNS record of a removed node", async () => {
		const { deps: ansibleDeps } = withAnsible();
		const remove = vi.fn(async () => true);

		await deps.registry.setState("eu-3", "retired");

		const result = await handleOrder(
			{ ...ansibleDeps, dns: { put: vi.fn(async () => {}), remove } },
			{ kind: "deprovision", id: "d5", node: "eu-3" },
		);

		expect(result).toMatchObject({ ok: true, message: "removed eu-3" });
		expect(remove).toHaveBeenCalledWith("eu-3.test");
	});

	it("deploys Uptime Kuma to a node and points the status host at it", async () => {
		const { deps: ansibleDeps, run } = withAnsible();
		const alias = vi.fn(async () => {});

		const result = await handleOrder(
			{
				...ansibleDeps,
				dns: { put: vi.fn(async () => {}), remove: vi.fn(async () => true), alias },
				status: {
					host: "status.test",
					vars: (target) => ({ status_host: "status.test", self: target.self }),
				},
			},
			{ kind: "deployStatus", id: "s1", node: "eu-1" },
		);

		expect(result.ok).toBe(true);
		expect(result.message).toMatch(/KUMA_URL to http:\/\/eu-1:3001/);
		expect(alias).toHaveBeenCalledWith("status.test", "eu-1.test");

		expect(run).toHaveBeenCalledWith({
			playbook: "uptime-kuma",
			host: "eu-1",
			vars: { status_host: "status.test", self: true },
		});
	});

	it("refuses to deploy Uptime Kuma without a status host", async () => {
		const { deps: ansibleDeps, run } = withAnsible();

		const result = await handleOrder(
			{ ...ansibleDeps, status: { host: null, vars: () => null } },
			{ kind: "deployStatus", id: "s2", node: "eu-2" },
		);

		expect(result).toMatchObject({
			ok: false,
			message: "the main node is missing KUMA_PUBLIC_URL",
		});

		expect(run).not.toHaveBeenCalled();
	});

	it("deploys monitoring, stores the remote write URL and starts Alloy on every node", async () => {
		const { deps: ansibleDeps, run, background } = withAnsible();
		const setRemoteWriteUrl = vi.fn(async () => {});

		const result = await handleOrder(
			{
				...ansibleDeps,
				monitoring: {
					vars: () => ({ grafana_admin_password: "pw", stack_dir: "/srv/colibri" }),
					remoteWriteUrl: () => null,
					setRemoteWriteUrl,
					alloyVars: (node, self, url) => ({ node: node.id, self, url }),
				},
			},
			{ kind: "deployMonitoring", id: "m1", node: "eu-2" },
		);

		expect(result.ok).toBe(true);
		expect(result.message).toMatch(/http:\/\/eu-2:3300/);

		await background.mock.calls[0]?.[0];

		expect(setRemoteWriteUrl).toHaveBeenCalledWith("http://eu-2:9090/api/v1/write");

		expect(run.mock.calls.map(([call]) => [call.playbook, call.host, call.vars])).toEqual([
			["monitoring", "eu-2", { grafana_admin_password: "pw", stack_dir: "/opt/colibri" }],
			["alloy", "eu-1", { node: "eu-1", self: true, url: "http://eu-2:9090/api/v1/write" }],
			["alloy", "eu-2", { node: "eu-2", self: false, url: "http://eu-2:9090/api/v1/write" }],
			["alloy", "eu-3", { node: "eu-3", self: false, url: "http://eu-2:9090/api/v1/write" }],
		]);
	});

	it("refuses to deploy monitoring without a Grafana password", async () => {
		const { deps: ansibleDeps, run } = withAnsible();

		const result = await handleOrder(
			{
				...ansibleDeps,
				monitoring: {
					vars: () => null,
					remoteWriteUrl: () => null,
					setRemoteWriteUrl: vi.fn(async () => {}),
					alloyVars: () => ({}),
				},
			},
			{ kind: "deployMonitoring", id: "m2", node: "eu-2" },
		);

		expect(result).toMatchObject({
			ok: false,
			message: "the main node is missing GRAFANA_ADMIN_PASSWORD",
		});

		expect(run).not.toHaveBeenCalled();
	});

	it("leaves Alloy to the join of a provisioned node", async () => {
		const { deps: ansibleDeps, run, background } = withAnsible();

		await handleOrder(
			{
				...ansibleDeps,
				monitoring: {
					vars: () => null,
					remoteWriteUrl: () => "http://eu-2:9090/api/v1/write",
					setRemoteWriteUrl: vi.fn(async () => {}),
					alloyVars: (node) => ({ node: node.id }),
				},
			},
			{
				kind: "provision",
				id: "p5",
				node: "eu-4",
				ip: "203.0.113.7",
				region: "eu",
				roles: ["api"],
				publicUrl: "https://eu-4.test",
				joinToken: "t",
			},
		);

		await background.mock.calls[0]?.[0];

		expect(run.mock.calls.map(([call]) => call.playbook)).toEqual(["bootstrap"]);
	});

	it("starts Alloy on a node that joins once monitoring exists", async () => {
		const { deps: ansibleDeps, run } = withAnsible();

		const monitoring = {
			vars: () => null,
			remoteWriteUrl: () => "http://eu-2:9090/api/v1/write",
			setRemoteWriteUrl: vi.fn(async () => {}),
			alloyVars: (node: { id: string }) => ({ node: node.id }),
		};

		expect(await startAlloyOnJoin({ ...ansibleDeps, monitoring }, "eu-3")).toMatchObject({
			ok: true,
		});

		expect(run.mock.calls.map(([call]) => [call.playbook, call.host, call.vars])).toEqual([
			["alloy", "eu-3", { node: "eu-3" }],
		]);
	});

	it("skips Alloy on join without monitoring or an unknown node", async () => {
		const { deps: ansibleDeps, run } = withAnsible();

		const monitoring = {
			vars: () => null,
			remoteWriteUrl: (): string | null => null,
			setRemoteWriteUrl: vi.fn(async () => {}),
			alloyVars: () => ({}),
		};

		expect(await startAlloyOnJoin({ ...ansibleDeps, monitoring }, "eu-3")).toBeNull();

		monitoring.remoteWriteUrl = () => "http://eu-2:9090/api/v1/write";

		expect(await startAlloyOnJoin({ ...ansibleDeps, monitoring }, "eu-9")).toBeNull();
		expect(run).not.toHaveBeenCalled();
	});

	it("spreads the database hosts once a failover node is provisioned", async () => {
		const { deps: ansibleDeps, background } = withAnsible();
		const spreadDatabaseHosts = vi.fn(async (): Promise<string[]> => []);

		await handleOrder(
			{
				...ansibleDeps,
				provisioning: { ...ansibleDeps.provisioning, spreadDatabaseHosts },
			},
			{
				kind: "provision",
				id: "p6",
				node: "fsn-1",
				ip: "203.0.113.9",
				region: "eu",
				roles: ["failover", "api"],
				publicUrl: "https://fsn-1.test",
				joinToken: "t",
			},
		);

		await background.mock.calls[0]?.[0];

		expect(spreadDatabaseHosts).toHaveBeenCalledTimes(1);
	});

	it("spreads the database hosts on request and names the nodes that failed", async () => {
		const { deps: ansibleDeps } = withAnsible();
		const spreadDatabaseHosts = vi.fn(async (): Promise<string[]> => []);

		const deps = {
			...ansibleDeps,
			provisioning: { ...ansibleDeps.provisioning, spreadDatabaseHosts },
		};

		expect(await handleOrder(deps, { kind: "databaseHosts", id: "h1" })).toMatchObject({
			ok: true,
		});

		spreadDatabaseHosts.mockResolvedValueOnce(["stl-1"]);

		expect(await handleOrder(deps, { kind: "databaseHosts", id: "h2" })).toEqual({
			id: "h2",
			ok: false,
			message: "writing the Postgres hosts failed on stl-1",
		});
	});

	it("passes failback to the main node's database", async () => {
		const run = vi.fn(async () => ({ ok: true, message: "hel-1 is the primary now" }));
		const check = vi.fn(async () => ({ ok: false, message: "hel-1\nFAIL hel-1 streams" }));
		const failback = { run, check };

		const result = await handleOrder(
			{ ...deps, failback },
			{ kind: "failback", id: "f1", node: "", force: true },
		);

		expect(result).toMatchObject({ ok: true, message: "hel-1 is the primary now" });
		expect(run).toHaveBeenCalledWith(undefined, true);

		expect(
			await handleOrder(
				{ ...deps, failback },
				{ kind: "switchoverCheck", id: "f3", node: "hel-1" },
			),
		).toMatchObject({ ok: false, message: "hel-1\nFAIL hel-1 streams" });

		expect(check).toHaveBeenCalledWith("hel-1");
		expect((await handleOrder(deps, { kind: "failback", id: "f2", node: "hel-1" })).ok).toBe(false);
	});

	it("marks the cluster busy during a switchover", async () => {
		let seen: string | null = null;

		const run = vi.fn(async () => {
			seen = clusterBusy();

			return { ok: true, message: "done" };
		});

		await handleOrder(
			{ ...deps, failback: { run, check: vi.fn() } },
			{ kind: "failback", id: "f4", node: "hel-1" },
		);

		expect(seen).toBe("switchover");
		expect(clusterBusy()).toBeNull();
	});

	it("refuses a second switchover while one is in flight", async () => {
		let finish = () => {};

		const run = vi.fn(async () => {
			await new Promise<void>((resolve) => {
				finish = resolve;
			});

			return { ok: true, message: "done" };
		});

		const failbackDeps = { ...deps, failback: { run, check: vi.fn() } };
		const first = handleOrder(failbackDeps, { kind: "failback", id: "f5", node: "hel-1" });

		await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));

		const secondOrder = handleOrder(failbackDeps, { kind: "failback", id: "f6", node: "hel-1" });

		await vi.waitFor(() => expect(clusterBusy()).toBe("switchover"));
		finish();

		const second = await secondOrder;

		expect(second.ok).toBe(false);
		expect(second.message).toMatch(/a switchover is running/);
		expect(run).toHaveBeenCalledTimes(1);
		expect((await first).ok).toBe(true);
		expect(clusterBusy()).toBeNull();
	});

	it("refuses to remove a node that still runs", async () => {
		const { deps: ansibleDeps, run } = withAnsible();

		expect(
			(await handleOrder(ansibleDeps, { kind: "deprovision", id: "d4", node: "eu-3" })).ok,
		).toBe(false);

		expect(run).not.toHaveBeenCalled();
	});
});

describe("rollout orders", () => {
	it("resumes rollouts and starts one at once with the given grace", async () => {
		const now = vi.fn(async () => "updated");

		await deps.registry.pauseRollout();
		deps = { ...deps, rollout: { running: () => false, now, hurry: vi.fn() } };

		const result = await handleOrder(deps, { kind: "rolloutNow", id: "r1", graceMinutes: 2 });

		expect(result.ok).toBe(true);
		expect(now).toHaveBeenCalledWith(2, false);
		expect(await deps.registry.rolloutPaused()).toBe(false);
	});

	it("hurries a running rollout instead of starting another one", async () => {
		const now = vi.fn();
		const hurry = vi.fn();

		await deps.registry.pauseRollout();

		const result = await handleOrder(
			{ ...deps, rollout: { running: () => true, now, hurry } },
			{ kind: "rolloutNow", id: "r2", graceMinutes: 2 },
		);

		expect(result.ok).toBe(true);
		expect(hurry).toHaveBeenCalledWith(2);
		expect(now).not.toHaveBeenCalled();
		expect(await deps.registry.rolloutPaused()).toBe(false);
	});

	it("starts a restart of every node", async () => {
		const now = vi.fn(async () => "restarting");

		deps = { ...deps, rollout: { running: () => false, now, hurry: vi.fn() } };

		const result = await handleOrder(deps, {
			kind: "rolloutNow",
			id: "r4",
			graceMinutes: 2,
			restart: true,
		});

		expect(result.ok).toBe(true);
		expect(now).toHaveBeenCalledWith(2, true);
	});

	it("refuses a restart while a rollout runs", async () => {
		const now = vi.fn();
		const hurry = vi.fn();

		const result = await handleOrder(
			{ ...deps, rollout: { running: () => true, now, hurry } },
			{ kind: "rolloutNow", id: "r5", graceMinutes: 2, restart: true },
		);

		expect(result.ok).toBe(false);
		expect(hurry).not.toHaveBeenCalled();
		expect(now).not.toHaveBeenCalled();
	});

	it("refuses without a rollout", async () => {
		const missing = await handleOrder(deps, { kind: "rolloutNow", id: "r3", graceMinutes: 2 });

		expect(missing.ok).toBe(false);
	});
});

describe("backup orders", () => {
	const withBackup = (ok: boolean) => {
		const run = vi.fn(async (_run: PlaybookRun) => ({
			ok,
			code: ok ? 0 : 2,
			tail: ["ERROR: [082]: unable to open repository"],
		}));

		return {
			run,
			deps: {
				...deps,
				ansible: { run, busy: false },
				backup: { vars: () => ({ stack_dir: "/opt/colibri", db_user: "colibri" }) },
			} satisfies OrderDeps,
		};
	};

	it("runs the backup playbook on the main node's own host and waits for it", async () => {
		const { deps: backupDeps, run } = withBackup(true);
		const result = await handleOrder(backupDeps, { kind: "backup", id: "b1", type: "full" });

		expect(result).toMatchObject({ ok: true, message: "the full backup on eu-1 finished" });

		expect(run).toHaveBeenCalledWith({
			playbook: "backup",
			host: "eu-1",
			vars: { stack_dir: "/opt/colibri", db_user: "colibri", backup_type: "full" },
		});
	});

	it("reports the playbook output when the backup fails, and refuses without Ansible", async () => {
		const { deps: backupDeps } = withBackup(false);
		const failed = await handleOrder(backupDeps, { kind: "backup", id: "b2", type: "incr" });
		const missing = await handleOrder(deps, { kind: "backup", id: "b3", type: "full" });

		expect(failed.ok).toBe(false);
		expect(failed.message).toContain("unable to open repository");
		expect(missing.ok).toBe(false);
	});
});

describe("network orders", () => {
	it("parks every node, the main node last, and keeps maintenance nodes as they are", async () => {
		const parkSelf = vi.fn();

		await deps.registry.setState("eu-3", "maintenance", null);
		deps.send.mockImplementation((node: string) => node === "eu-2");

		const result = await handleOrder(
			{ ...deps, parkSelf },
			{ kind: "networkDown", id: "n1", graceMinutes: 5 },
		);

		expect(result.ok).toBe(true);
		expect(await deps.registry.networkParked()).toBe(true);
		expect(deps.send).toHaveBeenCalledTimes(1);

		expect(deps.send).toHaveBeenCalledWith("eu-2", {
			t: "drain",
			mode: "maintenance",
			graceMinutes: 5,
		});

		expect((await deps.registry.node("eu-2"))?.state).toBe("draining");
		expect((await deps.registry.node("eu-3"))?.state).toBe("maintenance");
		expect(parkSelf).toHaveBeenCalledWith(5);
	});

	it("marks a node that isn't connected as maintenance", async () => {
		deps.send.mockReturnValue(false);

		const result = await handleOrder(
			{ ...deps, parkSelf: vi.fn() },
			{ kind: "networkDown", id: "n2" },
		);

		expect(result.message).toMatch(/eu-2 is not connected/);
		expect((await deps.registry.node("eu-2"))?.state).toBe("maintenance");
	});

	it("refuses network up while the network is running", async () => {
		const restartSelf = vi.fn();
		const result = await handleOrder({ ...deps, restartSelf }, { kind: "networkUp", id: "n3" });

		expect(result.ok).toBe(false);
		expect(restartSelf).not.toHaveBeenCalled();
	});

	it("records the nodes it parks, keeping earlier ones on a second run", async () => {
		await deps.registry.setState("eu-3", "maintenance", null);
		await handleOrder({ ...deps, parkSelf: vi.fn() }, { kind: "networkDown", id: "n4" });

		expect((await deps.registry.networkParkedNodes()).sort()).toEqual(["eu-1", "eu-2"]);

		await register("eu-4");
		await handleOrder({ ...deps, parkSelf: vi.fn() }, { kind: "networkDown", id: "n5" });

		expect((await deps.registry.networkParkedNodes()).sort()).toEqual(["eu-1", "eu-2", "eu-4"]);
	});

	it("restarts only the nodes network down parked, then the main node", async () => {
		const restartSelf = vi.fn();

		await deps.registry.setState("eu-3", "maintenance", null);
		await handleOrder({ ...deps, parkSelf: vi.fn() }, { kind: "networkDown", id: "n6" });
		await deps.registry.setState("eu-1", "maintenance", null);
		await deps.registry.setState("eu-2", "maintenance", null);
		deps.send.mockClear();

		const result = await handleOrder({ ...deps, restartSelf }, { kind: "networkUp", id: "n7" });

		expect(result.ok).toBe(true);
		expect(await deps.registry.networkParked()).toBe(false);
		expect(await deps.registry.networkParkedNodes()).toEqual([]);
		expect(deps.send).toHaveBeenCalledTimes(1);
		expect(deps.send).toHaveBeenCalledWith("eu-2", { t: "resume" });
		expect((await deps.registry.node("eu-1"))?.state).toBe("active");
		expect((await deps.registry.node("eu-2"))?.state).toBe("active");
		expect((await deps.registry.node("eu-3"))?.state).toBe("maintenance");
		expect(restartSelf).toHaveBeenCalledOnce();
	});

	it("leaves a parked node alone that was retired in the meantime", async () => {
		await handleOrder({ ...deps, parkSelf: vi.fn() }, { kind: "networkDown", id: "n8" });
		await deps.registry.setState("eu-3", "retired", null);
		deps.send.mockClear();

		const result = await handleOrder(
			{ ...deps, restartSelf: vi.fn() },
			{ kind: "networkUp", id: "n9" },
		);

		expect(result.message).toMatch(/eu-3 is retired and stays as it is/);
		expect(deps.send).not.toHaveBeenCalledWith("eu-3", expect.anything());
	});
});
