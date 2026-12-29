import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../config.js";
import type { SyncControl } from "../sync-control.js";
import { threadConfigs } from "./config.js";
import {
	inProcessRunner,
	type SyncRunner,
	type ThreadRunnerOptions,
	threadRunner,
} from "./runner.js";
import type { SyncThread, SyncThreadOptions } from "./thread.js";

const SPACE = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkchan";
const COMMUNITY = "did:plc:community";
const ALICE = "did:plc:alice";
const HINT = { rev: "3rev1", trigger: "notify", notifiedAt: 1 } as const;

const createContext = () => {
	const engine = {
		pause: vi.fn(),
		notifyWrite: vi.fn(),
		pendingWrites: vi.fn(() => [{ space: SPACE, author: ALICE, hint: HINT }]),
	};

	const route = { target: null as SyncControl | null };

	return {
		engine,
		route,
		nodeId: "hel-1",
		log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
		announce: { syncHint: vi.fn(), renewalHint: vi.fn() },
		syncEngine: engine,
		routeSync: (target: SyncControl | null) => {
			route.target = target;
		},
		primaryGate: { confirmed: vi.fn(async () => true) },
		credentials: { dropSession: vi.fn() },
		credentialPeers: { changed: (_community: string) => {} },
		hosts: { refresh: vi.fn(async () => "https://pds.test") },
		notifyTokens: { forget: vi.fn() },
	};
};

const createThread = () => {
	return {
		control: {
			notifyWrite: vi.fn(),
			notifyRepoRemoved: vi.fn(),
			identityChanged: vi.fn(),
			renewLapsedRegistration: vi.fn(async () => {}),
		} as unknown as SyncControl,
		authzChanged: vi.fn(),
		blocklistChanged: vi.fn(),
		credentialsChanged: vi.fn(),
		stop: vi.fn(async () => {}),
		kill: vi.fn(async () => {}),
	} satisfies SyncThread;
};

let ctx: ReturnType<typeof createContext>;
let threads: Array<ReturnType<typeof createThread>>;
let options: SyncThreadOptions[];
let onDied: ReturnType<typeof vi.fn<ThreadRunnerOptions["onDied"]>>;
let runner: SyncRunner;

beforeEach(() => {
	ctx = createContext();
	threads = [];
	options = [];
	onDied = vi.fn<ThreadRunnerOptions["onDied"]>();

	runner = threadRunner({
		ctx: ctx as unknown as ThreadRunnerOptions["ctx"],
		config: {} as Config,
		onDied,
		startThread: (given) => {
			const thread = createThread();

			options.push(given);
			threads.push(thread);

			return thread;
		},
	});
});

afterEach(() => {
	vi.useRealTimers();
});

describe("running sync on its own thread", () => {
	it("tells the thread that the blocked hosts changed", () => {
		runner.blocklistChanged();
		runner.start();
		runner.blocklistChanged();

		expect(threads[0]?.blocklistChanged).toHaveBeenCalledOnce();
	});

	it("leaves the engine of the main thread alone until the node is main", () => {
		expect(ctx.engine.pause).not.toHaveBeenCalled();
		expect(ctx.route.target).toBeNull();

		runner.start();

		expect(ctx.engine.pause).toHaveBeenCalled();
		expect(ctx.route.target).not.toBeNull();
	});

	it("gives the thread the writes that arrived before it started", () => {
		runner.start();

		expect(threads[0]?.control.notifyWrite).toHaveBeenCalledExactlyOnceWith(SPACE, ALICE, HINT);
	});

	it("gives the next thread the writes that arrived while none ran", async () => {
		runner.start();
		await runner.stop();
		ctx.engine.pendingWrites.mockReturnValue([]);
		await ctx.route.target?.notifyHostWrite(SPACE, "did:plc:bob", HINT);
		runner.start();

		expect(threads[1]?.control.notifyWrite).toHaveBeenCalledExactlyOnceWith(
			SPACE,
			"did:plc:bob",
			HINT,
		);

		expect(ctx.engine.notifyWrite).not.toHaveBeenCalled();
	});

	it("hands over the writes that arrive while the thread stops", async () => {
		runner.start();

		threads[0]?.stop.mockImplementation(async () => {
			ctx.route.target?.notifyWrite(SPACE, ALICE, HINT);
		});

		await runner.stop();

		expect(ctx.announce.syncHint).toHaveBeenCalledWith(SPACE, ALICE, HINT);
	});

	it("starts a new thread when the node becomes main again", async () => {
		runner.start();
		await runner.stop();
		runner.start();

		expect(threads).toHaveLength(2);

		ctx.route.target?.notifyRepoRemoved(SPACE, ALICE, {});

		expect(threads[1]?.control.notifyRepoRemoved).toHaveBeenCalled();
	});

	it("tells the thread that an account's identity changed", () => {
		runner.start();
		ctx.route.target?.identityChanged(ALICE);

		expect(threads[0]?.control.identityChanged).toHaveBeenCalledExactlyOnceWith(ALICE);
	});

	it("ends the thread at once when the lock is lost", () => {
		runner.start();
		runner.kill();

		expect(threads[0]?.kill).toHaveBeenCalled();
		expect(threads[0]?.stop).not.toHaveBeenCalled();
		expect(ctx.route.target).not.toBe(threads[0]?.control);
	});

	describe("after a crash", () => {
		const error = new Error("out of memory");

		beforeEach(() => {
			vi.useFakeTimers();
			ctx.engine.pendingWrites.mockReturnValue([]);
		});

		it("starts a new thread and repeats the last writes once", async () => {
			runner.start();
			ctx.route.target?.notifyWrite(SPACE, ALICE, HINT);
			options[0]?.onDied(error);

			expect(threads).toHaveLength(1);

			await vi.advanceTimersByTimeAsync(1_000);

			expect(threads).toHaveLength(2);
			expect(threads[1]?.control.notifyWrite).toHaveBeenCalledExactlyOnceWith(SPACE, ALICE, HINT);
			expect(onDied).not.toHaveBeenCalled();

			options[1]?.onDied(error);
			await vi.advanceTimersByTimeAsync(1_000);

			expect(threads[2]?.control.notifyWrite).not.toHaveBeenCalled();
		});

		it("repeats only the renewals that had not finished", async () => {
			const { promise, reject } = Promise.withResolvers<void>();

			runner.start();
			await ctx.route.target?.renewLapsedRegistration("finished", "3rev1");
			vi.mocked(threads[0]!.control.renewLapsedRegistration).mockReturnValue(promise);
			void ctx.route.target?.renewLapsedRegistration(SPACE, "3rev2");
			reject(new Error("the link closed"));
			options[0]?.onDied(error);
			void ctx.route.target?.renewLapsedRegistration("while down", "3rev3");
			await vi.advanceTimersByTimeAsync(1_000);

			expect(vi.mocked(threads[1]!.control.renewLapsedRegistration).mock.calls).toEqual([
				[SPACE, "3rev2"],
				["while down", "3rev3"],
			]);
		});

		it("gives up at the third crash in ten minutes", async () => {
			runner.start();

			for (const index of [0, 1, 2]) {
				options[index]?.onDied(error);
				await vi.advanceTimersByTimeAsync(1_000);
			}

			expect(threads).toHaveLength(3);
			expect(onDied).toHaveBeenCalledExactlyOnceWith(error);
		});

		it("keeps going when crashes are further apart", async () => {
			runner.start();

			for (const index of [0, 1, 2, 3]) {
				options[index]?.onDied(error);
				await vi.advanceTimersByTimeAsync(6 * 60_000);
			}

			expect(threads).toHaveLength(5);
			expect(onDied).not.toHaveBeenCalled();
		});

		it("hands the last writes over when the node stops before the restart", async () => {
			runner.start();
			ctx.route.target?.notifyWrite(SPACE, ALICE, HINT);
			options[0]?.onDied(error);
			await runner.stop();
			await vi.advanceTimersByTimeAsync(1_000);

			expect(ctx.announce.syncHint).toHaveBeenCalledExactlyOnceWith(SPACE, ALICE, HINT);
			expect(threads).toHaveLength(1);
		});

		it("doesn't restart once the lock is lost", async () => {
			runner.start();
			options[0]?.onDied(error);
			runner.kill();
			await vi.advanceTimersByTimeAsync(1_000);

			expect(threads).toHaveLength(1);
		});
	});

	it("hands over only the renewals that had not finished", async () => {
		runner.start();
		await ctx.route.target?.renewLapsedRegistration("finished", "3rev1");

		vi.mocked(threads[0]!.control.renewLapsedRegistration).mockReturnValue(new Promise(() => {}));

		void ctx.route.target?.renewLapsedRegistration(SPACE, "3rev2");
		await runner.stop();

		expect(ctx.announce.renewalHint).toHaveBeenCalledExactlyOnceWith(SPACE, "3rev2");
	});

	it("doesn't hand over writes that a stopped thread already had", async () => {
		runner.start();
		ctx.route.target?.notifyWrite(SPACE, ALICE, HINT);
		await runner.stop();

		expect(ctx.announce.syncHint).not.toHaveBeenCalled();
	});

	it("passes changed permissions and credentials on in both directions", async () => {
		const change = { community: COMMUNITY, collection: "social.colibri.beta.member" } as const;

		runner.authzChanged(change as never);
		runner.start();
		runner.authzChanged(change as never);
		ctx.credentialPeers.changed(COMMUNITY);

		expect(threads[0]?.authzChanged).toHaveBeenCalledExactlyOnceWith(change);
		expect(threads[0]?.credentialsChanged).toHaveBeenCalledWith(COMMUNITY);

		await options[0]?.calls.credentialsChanged(COMMUNITY);
		options[0]?.calls.spaceDeleted(SPACE);

		expect(ctx.credentials.dropSession).toHaveBeenCalledWith(COMMUNITY);
		expect(ctx.hosts.refresh).toHaveBeenCalledWith(COMMUNITY);
		expect(ctx.notifyTokens.forget).toHaveBeenCalledWith(SPACE);
		expect(await options[0]?.calls.primaryConfirmed()).toBe(true);
	});
});

describe("splitting the database connections", () => {
	it("keeps the total and gives sync the larger half", () => {
		const { main, sync } = threadConfigs({
			SYNC_THREAD: true,
			ROLES: ["main"],
			DATABASE_MAX_CONNECTIONS: 41,
			DATABASE_READ_MAX_CONNECTIONS: 60,
		} as Config);

		expect(main.DATABASE_WRITE_MAX_CONNECTIONS).toBe(20);
		expect(sync.DATABASE_WRITE_MAX_CONNECTIONS).toBe(21);
		expect(main.DATABASE_READ_MAX_CONNECTIONS).toBe(30);
		expect(sync.DATABASE_READ_MAX_CONNECTIONS).toBe(30);
	});

	it("prefers the limit for writes where one is set", () => {
		const { main, sync } = threadConfigs({
			SYNC_THREAD: true,
			ROLES: ["main"],
			DATABASE_MAX_CONNECTIONS: 100,
			DATABASE_WRITE_MAX_CONNECTIONS: 40,
			DATABASE_READ_MAX_CONNECTIONS: 60,
		} as Config);

		expect(main.DATABASE_WRITE_MAX_CONNECTIONS).toBe(20);
		expect(sync.DATABASE_WRITE_MAX_CONNECTIONS).toBe(20);
	});

	it("starts the verification threads only for the sync thread", () => {
		const { main, sync } = threadConfigs({
			SYNC_THREAD: true,
			ROLES: ["main"],
			SYNC_WORKER_THREADS: 24,
			DATABASE_MAX_CONNECTIONS: 40,
			DATABASE_READ_MAX_CONNECTIONS: 60,
		} as Config);

		expect(main.SYNC_WORKER_THREADS).toBe(0);
		expect(sync.SYNC_WORKER_THREADS).toBe(24);
	});

	it("changes nothing on a node that never runs the thread", () => {
		const sub = { SYNC_THREAD: true, ROLES: ["api"], DATABASE_MAX_CONNECTIONS: 40 } as Config;
		const off = { SYNC_THREAD: false, ROLES: ["main"], DATABASE_MAX_CONNECTIONS: 40 } as Config;

		expect(threadConfigs(sub).main).toBe(sub);
		expect(threadConfigs(off).main).toBe(off);
	});
});

describe("running sync on the main thread", () => {
	const createEngine = () => {
		return {
			start: vi.fn(async () => {}),
			pause: vi.fn(),
			isIdle: () => true,
			sweepSpace: vi.fn(async () => {}),
			renewLapsedRegistration: vi.fn(() => new Promise<void>(() => {})),
		};
	};

	const run = (engine: ReturnType<typeof createEngine>) => {
		return inProcessRunner({
			syncEngine: engine,
			syncStore: { listSpaces: async () => [{ uri: SPACE, authority: COMMUNITY }] },
			log: ctx.log,
			announce: ctx.announce,
			routeSync: ctx.routeSync,
		} as unknown as Parameters<typeof inProcessRunner>[0]);
	};

	it("checks the idle Spaces once the engine started", async () => {
		const engine = createEngine();

		run(engine).start();

		await vi.waitFor(() => expect(engine.sweepSpace).toHaveBeenCalledExactlyOnceWith(SPACE));
	});

	it("hands over a renewal that had not finished", async () => {
		const inProcess = run(createEngine());

		inProcess.start();
		void ctx.route.target?.renewLapsedRegistration(SPACE, "3rev2");
		await inProcess.stop();

		expect(ctx.announce.renewalHint).toHaveBeenCalledExactlyOnceWith(SPACE, "3rev2");
	});

	it("checks nothing when it stopped while the engine was starting", async () => {
		const engine = createEngine();
		const { promise, resolve } = Promise.withResolvers<void>();

		engine.start.mockReturnValue(promise);

		const inProcess = run(engine);

		inProcess.start();
		await inProcess.stop();
		resolve();
		await new Promise((settle) => setImmediate(settle));

		expect(engine.pause).toHaveBeenCalled();
		expect(engine.sweepSpace).not.toHaveBeenCalled();
	});
});
