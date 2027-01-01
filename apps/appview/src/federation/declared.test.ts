import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { XrpcError } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	appviewsOf,
	createDeclaredAppviews,
	createDeclaredStore,
	DECLARED_FAILURE_TTL_MS,
	DECLARED_RECHECK_MS,
	DECLARED_TTL_MS,
	type DeclaredEntry,
} from "./declared.js";

const USER = "did:plc:userxxxxxxxxxxxxxxxxxxxxxx";
const HOME = "did:web:home.example";
const OTHER = "did:web:other.example";

const setup = (published: string[]) => {
	const stored = new Map<string, DeclaredEntry>();
	let clock = 0;
	const fetch = vi.fn(async () => published);

	const declared = createDeclaredAppviews({
		load: async (did) => stored.get(did),
		save: async (did, entry) => {
			stored.set(did, entry);
		},
		fetch,
		now: () => new Date(clock),
	});

	return {
		declared,
		fetch,
		stored,
		advance: (ms: number) => {
			clock += ms;
		},
	};
};

describe("createDeclaredAppviews", () => {
	it("fetches the record once and answers from the cache until it expires", async () => {
		const { declared, fetch, advance } = setup([HOME]);

		await expect(declared.allows(USER, HOME)).resolves.toBe(true);
		advance(DECLARED_TTL_MS - 1);
		await expect(declared.allows(USER, HOME)).resolves.toBe(true);
		expect(fetch).toHaveBeenCalledOnce();

		advance(1);
		await declared.allows(USER, HOME);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("checks the record again for an unlisted AppView once the entry is a minute old", async () => {
		const { declared, fetch, advance } = setup([HOME]);

		await expect(declared.allows(USER, OTHER)).resolves.toBe(false);
		await expect(declared.allows(USER, OTHER)).resolves.toBe(false);
		expect(fetch).toHaveBeenCalledOnce();

		advance(DECLARED_RECHECK_MS);
		await declared.allows(USER, OTHER);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("takes an update from the firehose without fetching", async () => {
		const { declared, fetch } = setup([]);

		await declared.update(USER, [OTHER]);

		await expect(declared.allows(USER, OTHER)).resolves.toBe(true);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("shares one fetch between concurrent checks", async () => {
		const { declared, fetch } = setup([HOME]);

		await Promise.all([declared.allows(USER, HOME), declared.allows(USER, HOME)]);
		expect(fetch).toHaveBeenCalledOnce();
	});

	it("lists nothing for a minute after a failed lookup and keeps allows asking", async () => {
		const { declared, fetch, advance } = setup([HOME]);

		fetch.mockRejectedValueOnce(new Error("pds down"));

		await expect(declared.list(USER)).resolves.toEqual([]);
		await expect(declared.list(USER)).resolves.toEqual([]);
		expect(fetch).toHaveBeenCalledOnce();

		fetch.mockRejectedValueOnce(new Error("pds down"));

		await expect(declared.allows(USER, HOME)).rejects.toThrow("pds down");

		advance(DECLARED_FAILURE_TTL_MS);

		await expect(declared.list(USER)).resolves.toEqual([HOME]);
		expect(fetch).toHaveBeenCalledTimes(3);
	});
});

describe("createDeclaredStore", () => {
	let database: TestDatabase;

	beforeEach(async () => {
		database = await openTestDatabase();
	});

	afterEach(async () => {
		await database.destroy();
	});

	const storeAnswering = (failure: XrpcError) => {
		return createDeclaredStore({
			database,
			identity: {
				resolveDid: async () => ({ pds: "https://pds.example" }) as never,
			},
			clientFor: () => ({
				getPublicRecord: async () => {
					throw failure;
				},
			}),
		});
	};

	it.each([
		["RecordNotFound", "no such record"],
		["InvalidRequest", `Could not find repo: ${USER}`],
		["RepoDeactivated", "the repo is deactivated"],
	])("allows nothing when the PDS answers %s: %s", async (code, message) => {
		const declared = storeAnswering(new XrpcError(400, code, message, "getRecord"));

		await expect(declared.allows(USER, HOME)).resolves.toBe(false);
	});

	it("passes on other failures of the PDS", async () => {
		const declared = storeAnswering(
			new XrpcError(503, "UpstreamFailure", "down for maintenance", "getRecord"),
		);

		await expect(declared.allows(USER, HOME)).rejects.toThrow("down for maintenance");
	});
});

describe("appviewsOf", () => {
	it("keeps only the string entries of a record", () => {
		expect(appviewsOf({ appviews: [HOME, 3, null, OTHER] })).toEqual([HOME, OTHER]);
		expect(appviewsOf({})).toEqual([]);
		expect(appviewsOf(null)).toEqual([]);
	});
});
