import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ColibriClient, RegistrationView } from "../client.js";
import type {
	HistoryConnector,
	HistoryHorizonRequest,
	HistoryMessage,
	HistoryRequest,
} from "../connector.js";
import { MemoryBridgeStore } from "../store.js";
import { Bridge } from "./index.js";
import {
	CHANNEL,
	COMMUNITY,
	FakeConnector,
	fakeClient,
	REGISTRATION,
	ROOM,
	registration,
} from "./test-helpers.js";

const SECOND = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3lkchannel002`;
const REQUESTED = "2026-09-30T00:00:00.000Z";
const MONTH = "2026-08-31T00:00:00.000Z";
const WEEK = "2026-09-23T00:00:00.000Z";
const DAY = "2026-09-29T00:00:00.000Z";

class SizedHistory extends FakeConnector implements HistoryConnector {
	members = 10;
	horizons = new Map<string, string>();
	measured: HistoryHorizonRequest[] = [];
	requests: HistoryRequest[] = [];

	async fetchHistory(request: HistoryRequest): Promise<HistoryMessage[]> {
		this.requests.push(request);

		return [];
	}

	async listThreads() {
		return [];
	}

	async roomCreatedAt() {
		return "2020-01-01T00:00:00.000Z";
	}

	async remoteMemberCount() {
		return this.members;
	}

	async historyHorizon(request: HistoryHorizonRequest) {
		this.measured.push(request);

		const horizon = this.horizons.get(request.remoteRoom);

		if (!horizon || (request.since && horizon < request.since)) return undefined;

		return horizon;
	}
}

let connector: SizedHistory;
let store: MemoryBridgeStore;
let current: RegistrationView[];

const links = (since: string | undefined) => {
	const backfill = { ...(since ? { since } : {}), requestedAt: REQUESTED };

	return [
		registration({
			links: [
				{ channel: CHANNEL, remoteRoom: ROOM, remoteName: "general", backfill },
				{ channel: SECOND, remoteRoom: "room-2", remoteName: "random", backfill },
			] as RegistrationView["links"],
		}),
	];
};

const importClient = () => {
	const reportBackfill = vi.fn(async (_input: Record<string, unknown>) => {});

	return Object.assign(
		fakeClient(() => current),
		{ importMessages: vi.fn(async () => []), reportBackfill },
	);
};

let client: ReturnType<typeof importClient>;

const run = async () => {
	const running = new Bridge({
		client: client as unknown as ColibriClient,
		connector,
		store,
		sleep: async () => {},
		backfillReportIntervalMs: 0,
		historyCap: { messages: 100 },
		createEventStream: () => ({ start: () => {}, stop: () => {}, setChannels: () => {} }),
	});

	await running.start();
	await running.idle();

	return running;
};

const startsOf = () => {
	return new Map(connector.requests.map((request) => [request.remoteRoom, request.since]));
};

const reportedFrom = () => {
	return new Map(client.reportBackfill.mock.calls.map(([input]) => [input.channel, input.from]));
};

const reportedLimit = () => {
	return new Map(client.reportBackfill.mock.calls.map(([input]) => [input.channel, input.limit]));
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"], now: new Date(REQUESTED) });
	connector = new SizedHistory();
	store = new MemoryBridgeStore();
	client = importClient();
	current = links(MONTH);
});

describe("history import cap", () => {
	it("cuts every channel to the last 7 days for a server over 1,000 members", async () => {
		connector.members = 1001;

		await (await run()).stop();

		expect(startsOf()).toEqual(
			new Map([
				[ROOM, WEEK],
				["room-2", WEEK],
			]),
		);

		expect(reportedFrom().get(CHANNEL)).toBe(WEEK);
		expect(reportedLimit().get(CHANNEL)).toBe("members");
	});

	it("keeps 30 days when the busiest channel fits that window", async () => {
		current = links(undefined);
		connector.horizons.set("room-2", "2026-08-01T00:00:00.000Z");

		await (await run()).stop();

		expect(startsOf()).toEqual(
			new Map([
				[ROOM, MONTH],
				["room-2", MONTH],
			]),
		);

		expect(connector.measured[0]).toMatchObject({ until: REQUESTED, limit: 100 });
		expect(reportedLimit().get(CHANNEL)).toBe("messages");
	});

	it("steps down to 7 days when a channel is busy within the month", async () => {
		connector.horizons.set("room-2", "2026-09-10T00:00:00.000Z");

		await (await run()).stop();

		expect(startsOf()).toEqual(
			new Map([
				[ROOM, WEEK],
				["room-2", WEEK],
			]),
		);

		expect(connector.measured[0]).toMatchObject({ since: MONTH, until: REQUESTED, limit: 100 });
	});

	it("keeps the last day when a channel is busy within a single day", async () => {
		connector.horizons.set(ROOM, "2026-09-29T12:00:00.000Z");

		await (await run()).stop();

		expect(startsOf().get(ROOM)).toBe(DAY);
		expect(reportedLimit().get(CHANNEL)).toBe("messages");
	});

	it("reports the busier limit when both apply", async () => {
		connector.members = 5000;
		connector.horizons.set(ROOM, "2026-09-25T00:00:00.000Z");

		await (await run()).stop();

		expect(startsOf().get(ROOM)).toBe(DAY);
		expect(reportedLimit().get(CHANNEL)).toBe("messages");
	});

	it("keeps the picked range for a small, quiet server", async () => {
		await (await run()).stop();

		expect(startsOf().get(ROOM)).toBe(MONTH);
		expect(reportedFrom().get(CHANNEL)).toBe(MONTH);
		expect(reportedLimit().get(CHANNEL)).toBeUndefined();
	});

	it("keeps a picked range shorter than the cap", async () => {
		current = links(WEEK);
		connector.members = 5000;

		await (await run()).stop();

		expect(startsOf().get(ROOM)).toBe(WEEK);
		expect(reportedLimit().get(CHANNEL)).toBeUndefined();
	});

	it("skips the size checks when no import reaches past a day", async () => {
		current = links(DAY);
		connector.members = 5000;

		const remoteMemberCount = vi.spyOn(connector, "remoteMemberCount");

		await (await run()).stop();

		expect(remoteMemberCount).not.toHaveBeenCalled();
		expect(startsOf().get(ROOM)).toBe(DAY);
	});

	it("keeps a capped range after a restart", async () => {
		const key = `${COMMUNITY} ${REGISTRATION} ${CHANNEL} ${REQUESTED}`;

		connector.members = 5000;
		await (await run()).stop();

		const stored = await store.backfill(key);

		expect(stored).toMatchObject({ from: WEEK, limit: "members" });

		if (stored) await store.putBackfill(key, { ...stored, state: "running" });

		connector.members = 10;
		connector.requests = [];
		await (await run()).stop();

		expect(startsOf().get(ROOM)).toBe(WEEK);
		expect(reportedLimit().get(CHANNEL)).toBe("members");
	});

	it("checks the size again when an import fails before it starts", async () => {
		const key = `${COMMUNITY} ${REGISTRATION} ${CHANNEL} ${REQUESTED}`;

		connector.members = 5000;

		await store.putBackfill(key, {
			state: "running",
			from: REQUESTED,
			until: REQUESTED,
			threadsDone: [],
			imported: 0,
		});

		await (await run()).stop();

		expect(startsOf().get(ROOM)).toBe(WEEK);
	});
});
