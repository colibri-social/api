import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { repoHostMode } from "./host-mode.js";

const SPACE = "ats://did:plc:2hnjxkqm6bpuvvpjbztkxxxx/social.colibri.beta.channel.text/general";
const OTHER_SPACE = "ats://did:plc:2hnjxkqm6bpuvvpjbztkxxxx/social.colibri.beta.channel.text/other";
const AUTHOR = "did:plc:7fkdlwjqmzcuvvpjbztkyyyy";
const NOW = "2026-09-24T00:00:00.000Z";

let database: TestDatabase;

const setRepo = (space: string, mode: "native" | "polyfill") => {
	return database.db
		.insert(database.tables.polyfillRepos)
		.values({ space, author: AUTHOR, mode, updatedAt: NOW });
};

const setActor = (mode: "native" | "polyfill") => {
	return database.db
		.insert(database.tables.polyfillActors)
		.values({ did: AUTHOR, mode, checkedAt: NOW });
};

beforeEach(async () => {
	database = await openTestDatabase();
});

afterEach(() => database.destroy());

describe("repoHostMode", () => {
	it("is native for an author it knows nothing about", async () => {
		expect(await repoHostMode(database, SPACE, AUTHOR)).toBe("native");
	});

	it("uses the author's mode without a repo of their own", async () => {
		await setActor("polyfill");
		await setRepo(OTHER_SPACE, "native");

		expect(await repoHostMode(database, SPACE, AUTHOR)).toBe("polyfill");
	});

	it("uses the repo's mode without an author's mode", async () => {
		await setRepo(SPACE, "polyfill");

		expect(await repoHostMode(database, SPACE, AUTHOR)).toBe("polyfill");
	});

	it("prefers the repo's mode over the author's", async () => {
		await setActor("polyfill");
		await setRepo(SPACE, "native");

		expect(await repoHostMode(database, SPACE, AUTHOR)).toBe("native");
	});
});
