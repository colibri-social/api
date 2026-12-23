import { beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenRenewals, type OpenRenewals, RENEWAL_TTL_MS } from "./open-renewals.js";

const SPACE = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkchan";

let now: number;
let renewals: OpenRenewals;
let renew: ReturnType<typeof vi.fn<(space: string, spaceRev: string) => void>>;

beforeEach(() => {
	now = 0;
	renewals = createOpenRenewals(() => now);
	renew = vi.fn<(space: string, spaceRev: string) => void>();
});

describe("open renewals", () => {
	it("forget a renewal once it finished", async () => {
		await renewals.track(SPACE, "3rev1", Promise.resolve());

		expect(renewals.applyTo(renew)).toBe(0);
	});

	it("keep a renewal that is still running or was cut off", async () => {
		void renewals.track("running", "3rev1", new Promise(() => {}));
		await renewals.track("cut off", "3rev2", Promise.reject(new Error("the link closed")));

		expect(renewals.applyTo(renew)).toBe(2);

		expect(renew.mock.calls).toEqual([
			["running", "3rev1"],
			["cut off", "3rev2"],
		]);
	});

	it("are applied once", () => {
		renewals.hold(SPACE, "3rev1");

		expect(renewals.applyTo(renew)).toBe(1);
		expect(renewals.applyTo(renew)).toBe(0);
	});

	it("keep a newer renewal when an older one of the same Space finishes", async () => {
		const { promise, resolve } = Promise.withResolvers<void>();
		const older = renewals.track(SPACE, "3rev1", promise);

		renewals.hold(SPACE, "3rev2");
		resolve();
		await older;
		renewals.applyTo(renew);

		expect(renew).toHaveBeenCalledExactlyOnceWith(SPACE, "3rev2");
	});

	it("are dropped after ten minutes", () => {
		renewals.hold(SPACE, "3rev1");
		now = RENEWAL_TTL_MS;

		expect(renewals.applyTo(renew)).toBe(0);
	});
});
