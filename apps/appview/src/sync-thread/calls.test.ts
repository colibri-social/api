import { describe, expect, it, vi } from "vitest";
import { primaryConfirmedOver } from "./calls.js";

describe("asking the main thread whether the primary is confirmed", () => {
	it("passes the answer on", async () => {
		const request = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		const confirmed = primaryConfirmedOver({ request });

		expect(await confirmed()).toBe(true);
		expect(await confirmed()).toBe(false);
	});

	it("counts a missing answer as not confirmed", async () => {
		const request = vi.fn().mockRejectedValue(new Error("no answer"));

		expect(await primaryConfirmedOver({ request })()).toBe(false);
	});
});
