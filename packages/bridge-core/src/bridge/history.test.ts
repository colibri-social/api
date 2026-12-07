import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ColibriClient, ColibriRequestError, type RegistrationView } from "../client.js";
import type {
	HistoryConnector,
	HistoryMessage,
	HistoryRequest,
	HistoryThread,
	RoomAccess,
} from "../connector.js";
import { type BridgeStore, MemoryBridgeStore } from "../store.js";
import { Bridge } from "./index.js";
import {
	CHANNEL,
	COMMUNITY,
	FakeConnector,
	fakeClient,
	GUILD,
	REGISTRATION,
	ROOM,
	registration,
	startTestBridge,
	THREAD,
} from "./test-helpers.js";

let connector: FakeConnector;
let client: ReturnType<typeof fakeClient>;
let _bridge: Bridge;
let current: RegistrationView[];
let store: MemoryBridgeStore;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-24T01:00:00.000Z") });
	connector = new FakeConnector();
	current = [registration()];
	client = fakeClient(() => current);
	store = new MemoryBridgeStore();

	_bridge = await startTestBridge({
		client,
		connector,
		store,
	});
});

afterEach(() => {
	vi.useRealTimers();
});

const _inboundMessage = (id: string, markdown: string, extra: Record<string, unknown> = {}) => {
	return connector.context?.emit({
		type: "message",
		remoteSpace: GUILD,
		remoteRoom: ROOM,
		id,
		author: { id: "alice-1", name: "Alice" },
		markdown,
		...extra,
	});
};

describe("history import", () => {
	const SINCE = "2026-09-01T00:00:00.000Z";
	const REQUESTED = "2026-09-20T00:00:00.000Z";

	const at = (day: number, hour = 0) => {
		return `2026-09-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
	};

	const history = (id: string, createdAt: string, extra: Partial<HistoryMessage> = {}) => {
		return {
			remoteSpace: GUILD,
			remoteRoom: ROOM,
			id,
			author: { id: "alice-1", name: "Alice" },
			markdown: `message ${id}`,
			createdAt,
			...extra,
		};
	};

	class HistoryFake extends FakeConnector implements HistoryConnector {
		rooms: HistoryMessage[] = [];
		threadMessages = new Map<string, HistoryMessage[]>();
		threadList: HistoryThread[] = [];
		pageSize = 2;

		async fetchHistory(request: HistoryRequest) {
			const source = request.remoteThread
				? (this.threadMessages.get(request.remoteThread) ?? [])
				: this.rooms;

			const eligible = source.filter(
				(message) => !request.since || message.createdAt >= request.since,
			);

			const start = request.after
				? eligible.findIndex((message) => message.id === request.after) + 1
				: 0;

			return eligible.slice(start, start + this.pageSize);
		}
		async listThreads() {
			return this.threadList;
		}
		async roomCreatedAt() {
			return "2020-01-01T00:00:00.000Z";
		}
	}

	class DeniedHistoryFake extends HistoryFake {
		access: RoomAccess | undefined = "noAccess";

		async historyAccess() {
			return this.access;
		}
	}

	let history_: HistoryFake;
	let store: BridgeStore;

	const withHistory = (backfill: { since?: string; requestedAt: string }) => {
		return registration({
			links: [
				{ channel: CHANNEL, remoteRoom: ROOM, remoteName: "general", backfill },
			] as RegistrationView["links"],
		});
	};

	const importClient = () => {
		const importMessages = vi.fn(
			async (input: { channel: string; messages: Array<{ remoteMessage: string }> }) =>
				input.messages.map((message) => ({
					remoteMessage: message.remoteMessage,
					rkey: `3lkimp${message.remoteMessage}`,
				})),
		);

		const reportBackfill = vi.fn(async (_input: Record<string, unknown>) => {});

		return Object.assign(
			fakeClient(() => current),
			{ importMessages, reportBackfill },
		);
	};

	let importing: ReturnType<typeof importClient>;

	const launch = async (connectorFor: HistoryFake = history_, batchSize = 25) => {
		const running = new Bridge({
			client: importing as unknown as ColibriClient,
			connector: connectorFor,
			store,
			sleep: async () => {},
			backfillBatchSize: batchSize,
			backfillReportIntervalMs: 0,
			createEventStream: () => ({ start: () => {}, stop: () => {}, setChannels: () => {} }),
		});

		await running.start();

		return running;
	};

	const run = async (connectorFor: HistoryFake = history_, batchSize = 25) => {
		const running = await launch(connectorFor, batchSize);

		await running.idle();

		return running;
	};

	const imported = () => {
		return importing.importMessages.mock.calls.map(([input]) => ({
			channel: input.channel,
			ids: input.messages.map((message) => message.remoteMessage),
		}));
	};

	const lastReport = () => {
		return importing.reportBackfill.mock.calls.at(-1)?.[0];
	};

	beforeEach(() => {
		history_ = new HistoryFake();
		store = new MemoryBridgeStore();
		importing = importClient();
		current = [withHistory({ since: SINCE, requestedAt: REQUESTED })];
	});

	it("imports oldest first and links replies to messages imported earlier", async () => {
		history_.rooms = [
			history("m1", at(2)),
			history("m2", at(3), { replyTo: "m1" }),
			history("m3", at(4)),
			history("m4", at(21)),
		];

		history_.pageSize = 10;

		await run();

		expect(imported()).toEqual([
			{ channel: CHANNEL, ids: ["m1"] },
			{ channel: CHANNEL, ids: ["m2", "m3"] },
		]);

		const second = importing.importMessages.mock.calls[1]?.[0] as unknown as {
			messages: Array<{ parent?: unknown; createdAt: string }>;
		};

		expect(second.messages[0]).toMatchObject({
			parent: { did: COMMUNITY, rkey: "3lkimpm1" },
			createdAt: at(3),
		});

		expect(lastReport()).toMatchObject({
			channel: CHANNEL,
			requestedAt: REQUESTED,
			state: "done",
			imported: 3,
			from: SINCE,
			until: REQUESTED,
			reached: at(4),
		});
	});

	it("skips messages the bridge already relayed", async () => {
		history_.rooms = [history("m1", at(2)), history("m2", at(3)), history("m3", at(4))];

		await store.put({
			registration: `${COMMUNITY} ${REGISTRATION}`,
			channel: CHANNEL,
			kind: "message",
			remoteId: "m2",
			rkey: `${CHANNEL} ${COMMUNITY} 3lklive`,
			origin: "remote",
		});

		await run();

		expect(imported().flatMap((call) => call.ids)).toEqual(["m1", "m3"]);
		expect(lastReport()).toMatchObject({ state: "done", imported: 2 });
	});

	it("imports a thread when the walk reaches it, before newer channel messages", async () => {
		history_.rooms = [history("m1", at(2)), history("m3", at(5))];

		history_.threadList = [
			{
				id: "t1",
				name: "Plans",
				anchor: "m1",
				author: { id: "bob-1", name: "Bob" },
				createdAt: at(3),
			},
		];

		history_.threadMessages.set("t1", [
			history("tm1", at(3, 1), { remoteThread: "t1" }),
			history("tm2", at(6), { remoteThread: "t1" }),
		]);

		await run();

		expect(importing.createThread).toHaveBeenCalledWith(
			expect.objectContaining({
				channel: CHANNEL,
				name: "Plans",
				anchor: { did: COMMUNITY, rkey: "3lkimpm1" },
				remoteThread: "t1",
				createdAt: at(3),
			}),
		);

		expect(imported()).toEqual([
			{ channel: CHANNEL, ids: ["m1"] },
			{ channel: THREAD, ids: ["tm1", "tm2"] },
			{ channel: CHANNEL, ids: ["m3"] },
		]);
	});

	it("resumes from its stored cursor after a restart", async () => {
		history_.rooms = [history("m1", at(2)), history("m2", at(3)), history("m3", at(4))];

		await store.putBackfill(`${COMMUNITY} ${REGISTRATION} ${CHANNEL} ${REQUESTED}`, {
			state: "running",
			from: SINCE,
			until: REQUESTED,
			cursor: "m1",
			threadsDone: [],
			imported: 1,
			reached: at(2),
		});

		await run();

		expect(imported().flatMap((call) => call.ids)).toEqual(["m2", "m3"]);
		expect(lastReport()).toMatchObject({ state: "done", imported: 3 });
	});

	it("reports steady progress and runs again for a new request", async () => {
		history_.rooms = [history("m1", at(2)), history("m2", at(3)), history("m3", at(4))];

		const running = await run(history_, 1);

		const reached = importing.reportBackfill.mock.calls
			.map(([input]) => input.reached as string | undefined)
			.filter((value): value is string => Boolean(value));

		expect(reached).toEqual([...reached].sort());
		expect(reached.at(-1)).toBe(at(4));
		await running.stop();

		current = [withHistory({ requestedAt: "2026-09-22T00:00:00.000Z" })];
		importing.importMessages.mockClear();
		history_.rooms.push(history("m5", at(21)));
		await run();

		expect(imported().flatMap((call) => call.ids)).toEqual(["m5"]);

		expect(lastReport()).toMatchObject({
			requestedAt: "2026-09-22T00:00:00.000Z",
			from: "2020-01-01T00:00:00.000Z",
			state: "done",
		});
	});

	it("waits out rate limit hints without failing the import", async () => {
		history_.rooms = [history("m1", at(2))];

		for (let attempt = 0; attempt < 12; attempt++) {
			importing.importMessages.mockRejectedValueOnce(
				new ColibriRequestError(429, "RateLimitExceeded", "slow down", 60),
			);
		}

		await run();

		expect(importing.importMessages).toHaveBeenCalledTimes(13);
		expect(lastReport()).toMatchObject({ state: "done", imported: 1 });
	});

	it("imports the channels of one community one at a time", async () => {
		const SECOND = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3lkchannel003`;

		class Tracking extends HistoryFake {
			active = 0;
			peak = 0;

			override async fetchHistory(request: HistoryRequest) {
				this.active++;
				this.peak = Math.max(this.peak, this.active);
				await new Promise((resolve) => setTimeout(resolve, 1));
				this.active--;

				const page = await super.fetchHistory(request);

				return page.filter((message) => message.remoteRoom === request.remoteRoom);
			}
		}

		const tracking = new Tracking();
		const backfill = { since: SINCE, requestedAt: REQUESTED };

		tracking.rooms = [history("a1", at(2)), history("b1", at(3), { remoteRoom: "room-2" })];

		current = [
			registration({
				links: [
					{ channel: CHANNEL, remoteRoom: ROOM, remoteName: "general", backfill },
					{ channel: SECOND, remoteRoom: "room-2", remoteName: "random", backfill },
				] as RegistrationView["links"],
			}),
		];

		await run(tracking);

		expect(tracking.peak).toBe(1);
		expect(new Set(imported().map((call) => call.channel))).toEqual(new Set([CHANNEL, SECOND]));
	});

	describe("with two channels in one community", () => {
		const SECOND = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3lkchannel003`;
		const backfill = { since: SINCE, requestedAt: REQUESTED };

		class Gated extends HistoryFake {
			blocked = new Set<string>();
			release = () => {};

			private readonly gate = new Promise<void>((resolve) => {
				this.release = resolve;
			});

			override async fetchHistory(request: HistoryRequest) {
				this.blocked.add(request.remoteRoom);
				await this.gate;

				const page = await super.fetchHistory(request);

				return page.filter((message) => message.remoteRoom === request.remoteRoom);
			}
		}

		let gated: Gated;

		const reportsFor = (channel: string) => {
			return importing.reportBackfill.mock.calls
				.map(([input]) => input)
				.filter((input) => input.channel === channel);
		};

		beforeEach(() => {
			gated = new Gated();
			gated.rooms = [history("a1", at(2)), history("b1", at(3), { remoteRoom: "room-2" })];

			current = [
				registration({
					links: [
						{ channel: CHANNEL, remoteRoom: ROOM, remoteName: "general", backfill },
						{ channel: SECOND, remoteRoom: "room-2", remoteName: "random", backfill },
					] as RegistrationView["links"],
				}),
			];
		});

		it("reports the waiting channel as queued until its turn starts", async () => {
			const running = await launch(gated);

			await vi.waitFor(() => expect(gated.blocked.size).toBe(1));

			const waiting = gated.blocked.has(ROOM) ? SECOND : CHANNEL;
			const active = waiting === SECOND ? CHANNEL : SECOND;

			expect(reportsFor(waiting).map((input) => input.state)).toEqual(["queued"]);
			expect(reportsFor(active).map((input) => input.state)).not.toContain("queued");

			gated.release();
			await running.idle();

			expect(reportsFor(waiting).at(0)).toMatchObject({ state: "queued", imported: 0 });
			expect(reportsFor(waiting).at(-1)).toMatchObject({ state: "done", imported: 1 });
		});

		it("repeats the queued report while the channel waits", async () => {
			vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

			const running = await launch(gated);

			await vi.waitFor(() => expect(gated.blocked.size).toBe(1));

			const waiting = gated.blocked.has(ROOM) ? SECOND : CHANNEL;

			await vi.advanceTimersByTimeAsync(20 * 60 * 1000);

			expect(reportsFor(waiting).map((input) => input.state)).toEqual([
				"queued",
				"queued",
				"queued",
			]);

			gated.release();
			await running.idle();
			await vi.advanceTimersByTimeAsync(20 * 60 * 1000);

			expect(reportsFor(waiting).filter((input) => input.state === "queued")).toHaveLength(3);
		});

		it("does not queue an import that already finished", async () => {
			await store.putBackfill(`${COMMUNITY} ${REGISTRATION} ${SECOND} ${REQUESTED}`, {
				state: "done",
				from: SINCE,
				until: REQUESTED,
				threadsDone: [],
				imported: 1,
			});

			const running = await launch(gated);

			await vi.waitFor(() => expect(gated.blocked.has(ROOM)).toBe(true));
			await vi.waitFor(() => expect(running.health().backfillsActive).toBe(1));

			expect(running.health().backfillsWaiting).toBe(0);
			expect(reportsFor(SECOND)).toEqual([]);

			gated.release();
			await running.idle();
		});
	});

	it("resumes an import that failed before", async () => {
		history_.rooms = [history("m1", at(2)), history("m2", at(3)), history("m3", at(4))];

		await store.putBackfill(`${COMMUNITY} ${REGISTRATION} ${CHANNEL} ${REQUESTED}`, {
			state: "failed",
			from: SINCE,
			until: REQUESTED,
			cursor: "m1",
			threadsDone: [],
			imported: 1,
			reached: at(2),
		});

		await run();

		expect(imported().flatMap((call) => call.ids)).toEqual(["m2", "m3"]);
		expect(lastReport()).toMatchObject({ state: "done", imported: 3 });
	});

	it("waits before retrying an import that failed in this run", async () => {
		history_.rooms = [history("m1", at(2))];

		importing.importMessages.mockRejectedValueOnce(
			new ColibriRequestError(400, "OutsideBackfillRange", "outside", null),
		);

		const running = await run();

		await running.refresh();
		await running.idle();

		expect(importing.importMessages).toHaveBeenCalledTimes(1);
		expect(lastReport()).toMatchObject({ state: "failed" });
	});

	it("retries a failed import on its own once the wait is over", async () => {
		vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: new Date(REQUESTED) });
		history_.rooms = [history("m1", at(2))];

		importing.importMessages.mockRejectedValueOnce(
			new ColibriRequestError(400, "OutsideBackfillRange", "outside", null),
		);

		const running = await run();

		expect(lastReport()).toMatchObject({ state: "failed" });

		await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
		await running.idle();

		expect(importing.importMessages).toHaveBeenCalledTimes(2);
		expect(lastReport()).toMatchObject({ state: "done", imported: 1 });
	});

	it("waits longer after each failed retry", async () => {
		vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: new Date(REQUESTED) });
		history_.rooms = [history("m1", at(2))];

		const refused = new ColibriRequestError(400, "OutsideBackfillRange", "outside", null);

		importing.importMessages.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused);

		const running = await run();

		await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
		await running.idle();
		await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
		await running.idle();

		expect(importing.importMessages).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
		await running.idle();

		expect(importing.importMessages).toHaveBeenCalledTimes(3);
		expect(lastReport()).toMatchObject({ state: "done" });
	});

	it("keeps the import resumable when the bridge stops during a failed request", async () => {
		history_.rooms = [history("m1", at(2))];

		let stopping: Promise<void> | undefined;

		const running = new Bridge({
			client: importing as unknown as ColibriClient,
			connector: history_,
			store,
			sleep: async () => {},
			backfillReportIntervalMs: 0,
			createEventStream: () => ({ start: () => {}, stop: () => {}, setChannels: () => {} }),
		});

		importing.importMessages.mockImplementationOnce(async () => {
			stopping = running.stop();

			throw new ColibriRequestError(429, "RateLimited", "slow down", 60);
		});

		await running.start();
		await vi.waitFor(() => expect(stopping).toBeDefined());
		await stopping;

		expect(
			await store.backfill(`${COMMUNITY} ${REGISTRATION} ${CHANNEL} ${REQUESTED}`),
		).toMatchObject({ state: "running" });

		expect(importing.reportBackfill.mock.calls.map(([input]) => input.state)).not.toContain(
			"failed",
		);
	});

	it("marks the import failed when the AppView refuses it", async () => {
		history_.rooms = [history("m1", at(2))];

		importing.importMessages.mockRejectedValueOnce(
			new ColibriRequestError(400, "OutsideBackfillRange", "outside", null),
		);

		await run();

		expect(lastReport()).toMatchObject({ state: "failed", imported: 0 });
	});

	it("reports why an import failed when the bridge can't read the room", async () => {
		const denied = new DeniedHistoryFake();

		denied.rooms = [history("m1", at(2))];
		denied.access = "noHistory";

		await run(denied);

		expect(importing.importMessages).not.toHaveBeenCalled();
		expect(lastReport()).toMatchObject({ state: "failed", failure: "noHistory" });
	});

	it("reports why an import failed when the room turns unreadable halfway", async () => {
		const refused = new Error("Missing Access");

		class RefusingHistoryFake extends HistoryFake {
			override async fetchHistory(): Promise<HistoryMessage[]> {
				throw refused;
			}

			accessFailure(error: unknown) {
				return error === refused ? ("noAccess" as const) : undefined;
			}
		}

		await run(new RefusingHistoryFake());

		expect(lastReport()).toMatchObject({ state: "failed", failure: "noAccess" });
	});

	it("drops the failure reason once the bridge can read the room again", async () => {
		const denied = new DeniedHistoryFake();

		denied.rooms = [history("m1", at(2))];

		await store.putBackfill(`${COMMUNITY} ${REGISTRATION} ${CHANNEL} ${REQUESTED}`, {
			state: "failed",
			from: SINCE,
			until: REQUESTED,
			threadsDone: [],
			imported: 0,
			failure: "noAccess",
		});

		denied.access = undefined;

		await run(denied);

		expect(lastReport()).toMatchObject({ state: "done", imported: 1 });
		expect(lastReport()).not.toHaveProperty("failure");
	});
});
