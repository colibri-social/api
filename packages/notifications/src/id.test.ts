import { describe, expect, it } from "vitest";
import { isId, nextId } from "./id.js";

describe("nextId", () => {
	it("stays unique and in order when many ids are made at once", () => {
		const ids = Array.from({ length: 20_000 }, () => nextId());

		expect(new Set(ids).size).toBe(ids.length);
		expect([...ids].sort()).toEqual(ids);
		expect(ids.every(isId)).toBe(true);
	});
});
