import { describe, expect, it } from "vitest";
import { isUniqueViolation } from "./unique-violation.js";

const withCode = (code: string, message = "refused") => {
	return Object.assign(new Error(message), { code });
};

describe("isUniqueViolation", () => {
	it("matches a Postgres unique violation, also behind a failed query", () => {
		const violation = withCode("23505");

		expect(isUniqueViolation(violation)).toBe(true);
		expect(isUniqueViolation(new Error("Failed query", { cause: violation }))).toBe(true);
	});

	it("matches a SQLite unique constraint and no other constraint", () => {
		const unique = withCode("SQLITE_CONSTRAINT", "UNIQUE constraint failed: reactions.space");
		const missing = withCode("SQLITE_CONSTRAINT", "NOT NULL constraint failed: reactions.space");

		expect(isUniqueViolation(unique)).toBe(true);
		expect(isUniqueViolation(missing)).toBe(false);
	});

	it("leaves other errors alone", () => {
		expect(isUniqueViolation(withCode("23503"))).toBe(false);
		expect(isUniqueViolation(new Error("timeout"))).toBe(false);
		expect(isUniqueViolation(undefined)).toBe(false);
	});
});
