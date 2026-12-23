import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "./context.js";
import { createHeldHints, type HeldHints } from "./held-hints.js";

type NotifyWrite = AppContext["sync"]["notifyWrite"];

const SPACE = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkchan";
const ALICE = "did:plc:alice";
const BOB = "did:plc:bob";

let now: number;
let hints: HeldHints;
let notifyWrite: ReturnType<typeof vi.fn<NotifyWrite>>;

beforeEach(() => {
	now = 0;
	hints = createHeldHints(() => now);
	notifyWrite = vi.fn<NotifyWrite>();
});

describe("held hints", () => {
	it("are applied once", () => {
		hints.hold(SPACE, ALICE, { rev: "3rev1", trigger: "notify", notifiedAt: 0 });
		hints.hold(SPACE, BOB, { trigger: "clientHint", notifiedAt: 1 });

		expect(hints.applyTo({ notifyWrite })).toBe(2);
		expect(hints.applyTo({ notifyWrite })).toBe(0);

		expect(notifyWrite.mock.calls).toEqual([
			[SPACE, ALICE, { rev: "3rev1", trigger: "notify", notifiedAt: 0 }],
			[SPACE, BOB, { trigger: "clientHint", notifiedAt: 1 }],
		]);
	});

	it("are dropped after a minute", () => {
		hints.hold(SPACE, ALICE, { trigger: "clientHint", notifiedAt: 0 });
		now = 60_000;

		expect(hints.applyTo({ notifyWrite })).toBe(0);
		expect(notifyWrite).not.toHaveBeenCalled();
	});

	it("keep a known revision when a later hint for the same repo has none", () => {
		hints.hold(SPACE, ALICE, { rev: "3rev1", trigger: "notify", notifiedAt: 0 });
		hints.hold(SPACE, ALICE, { trigger: "clientHint", notifiedAt: 5 });

		expect(hints.applyTo({ notifyWrite })).toBe(1);

		expect(notifyWrite).toHaveBeenCalledWith(SPACE, ALICE, {
			rev: "3rev1",
			trigger: "clientHint",
			notifiedAt: 5,
		});
	});
});
