import { describe, expect, it } from "vitest";
import { handleChipPolicy } from "./handle-chip.js";

describe("handleChipPolicy", () => {
	it("keeps the known values", () => {
		expect(handleChipPolicy("owner")).toBe("owner");
		expect(handleChipPolicy("host")).toBe("host");
		expect(handleChipPolicy("none")).toBe("none");
	});

	it("reads anything else as owner", () => {
		expect(handleChipPolicy(undefined)).toBe("owner");
		expect(handleChipPolicy("sparkly")).toBe("owner");
		expect(handleChipPolicy(1)).toBe("owner");
	});
});
