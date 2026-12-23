import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	ALICE,
	AUTHORITY,
	advanced,
	BOB,
	cursor,
	engineFor,
	resetState,
	SPACE,
	state,
} from "../test/engine-fixtures.js";

beforeEach(resetState);

describe("accounts on a blocked PDS", () => {
	it("skips their repos, drops what was synced and syncs again once unblocked", async () => {
		const blocked = new Set([ALICE]);
		const sync = vi.fn(async (_space: string, _author: string) => advanced("3new"));

		const { engine } = engineFor([], sync, {
			engine: { isBlocked: async (did) => blocked.has(did) },
		});

		state.cursors.set(ALICE, cursor(ALICE, "3old"));
		engine.notifyWrite(SPACE, ALICE);
		engine.notifyWrite(SPACE, BOB);
		await engine.drain();

		expect(sync.mock.calls.map(([, author]) => author)).toEqual([BOB]);
		expect(state.dropped).toEqual([ALICE]);

		blocked.clear();
		engine.notifyWrite(SPACE, ALICE);
		await engine.drain();

		expect(sync).toHaveBeenCalledWith(SPACE, ALICE);
	});

	it("leaves a Space on a blocked PDS alone and keeps its data", async () => {
		const sync = vi.fn(async () => advanced("3new"));

		const { engine, credentials } = engineFor([{ did: BOB, rev: "3a" }], sync, {
			engine: { isBlocked: async (did) => did === AUTHORITY },
		});

		state.orphaned = true;
		await engine.sweepSpace(SPACE, { urgent: true });
		await engine.drain();

		expect(sync).not.toHaveBeenCalled();
		expect(credentials.reauthorize).not.toHaveBeenCalled();
		expect(state.droppedSpaces).toEqual([]);
	});
});
