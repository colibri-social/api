import { beforeEach, describe, expect, it, vi } from "vitest";
import { type ControlledEngine, localSyncControl, type SyncControl } from "./sync-control.js";

const SPACE = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkchan";
const ALICE = "did:plc:alice";
const FAILURE = new Error("host unreachable");

const HINT = { rev: "3rev1", trigger: "notify", notifiedAt: 1 } as const;

const createEngine = () => {
	return {
		notifyWrite: vi.fn<ControlledEngine["notifyWrite"]>(),
		hostNotified: vi.fn<ControlledEngine["hostNotified"]>(async () => {}),
		notifyRepoRemoved: vi.fn<ControlledEngine["notifyRepoRemoved"]>(),
		notifySpaceDeleted: vi.fn<ControlledEngine["notifySpaceDeleted"]>(),
		confirmSpaceDeleted: vi.fn<ControlledEngine["confirmSpaceDeleted"]>(async () => {}),
		renewLapsedRegistration: vi.fn<ControlledEngine["renewLapsedRegistration"]>(async () => {}),
		sweepSpace: vi.fn<ControlledEngine["sweepSpace"]>(async () => {}),
		wake: vi.fn<ControlledEngine["wake"]>(),
		identityChanged: vi.fn<ControlledEngine["identityChanged"]>(),
		publish: vi.fn<ControlledEngine["publish"]>(),
	};
};

let engine: ReturnType<typeof createEngine>;
let warn: ReturnType<typeof vi.fn>;
let control: SyncControl;

beforeEach(() => {
	engine = createEngine();
	warn = vi.fn();
	control = localSyncControl(engine, { warn } as never);
});

describe("a write reported by a host", () => {
	it("waits until the engine knows that the host is back", async () => {
		let hostIsBack = () => {};

		engine.hostNotified.mockReturnValue(
			new Promise((resolve) => {
				hostIsBack = resolve;
			}),
		);

		const notified = control.notifyHostWrite(SPACE, ALICE, HINT);

		expect(engine.hostNotified).toHaveBeenCalledWith(ALICE);
		expect(engine.notifyWrite).not.toHaveBeenCalled();

		hostIsBack();
		await notified;

		expect(engine.notifyWrite).toHaveBeenCalledWith(SPACE, ALICE, HINT);
	});
});

describe("work that fails in the background", () => {
	it("logs a failed deletion check", async () => {
		engine.confirmSpaceDeleted.mockRejectedValue(FAILURE);
		control.confirmSpaceDeleted(SPACE);

		await vi.waitFor(() =>
			expect(warn).toHaveBeenCalledWith({ space: SPACE, err: FAILURE }, "space.deleteCheckFailed"),
		);
	});

	it("logs a failed registration renewal", async () => {
		engine.renewLapsedRegistration.mockRejectedValue(FAILURE);
		void control.renewLapsedRegistration(SPACE, "3rev2");

		await vi.waitFor(() =>
			expect(warn).toHaveBeenCalledWith({ space: SPACE, err: FAILURE }, "registration.renewFailed"),
		);
	});

	it("logs a failed sweep of a new Space", async () => {
		engine.sweepSpace.mockRejectedValue(FAILURE);
		control.sweepNewSpace(SPACE);

		expect(engine.sweepSpace).toHaveBeenCalledWith(SPACE, { urgent: true });

		await vi.waitFor(() =>
			expect(warn).toHaveBeenCalledWith({ space: SPACE, error: FAILURE }, "sweep.failed"),
		);
	});
});

describe("an account whose identity changed", () => {
	it("is passed on to the engine", () => {
		control.identityChanged(ALICE);

		expect(engine.identityChanged).toHaveBeenCalledExactlyOnceWith(ALICE);
	});
});
