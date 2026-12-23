import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	AUTHORITY,
	deferred,
	engineFor,
	resetState,
	settle,
	store,
} from "../test/engine-fixtures.js";
import type { SpaceSyncEngine } from "./engine.js";

type Listing = {
	space: string;
	finish: () => void;
	fail: (error: Error) => void;
};

const SPACES = ["a", "b", "c", "d", "e", "f"].map((skey) => {
	return `at:space/${AUTHORITY}/social.colibri.beta.channel.text/${skey}`;
});

const URGENT = `at:space/${AUTHORITY}/social.colibri.beta.channel.text/urgent`;

const log = vi.fn();

let listings: Listing[];
let engine: SpaceSyncEngine;

const listed = () => {
	return listings.map(({ space }) => space);
};

const waitForListings = async (count: number) => {
	await vi.waitFor(() => expect(listings.length).toBeGreaterThanOrEqual(count));
	await settle();
	await settle();
};

beforeEach(() => {
	resetState();
	log.mockClear();
	listings = [];

	const allWriters = async function* (space: string) {
		const gate = deferred();
		let failure: Error | null = null;

		listings.push({
			space,
			finish: gate.resolve,
			fail: (error) => {
				failure = error;
				gate.resolve();
			},
		});

		await gate.promise;

		if (failure) throw failure;

		yield* [];
	};

	const setup = engineFor([], async () => undefined, {
		engine: {
			client: { allWriters } as never,
			store: {
				...store(),
				listSpaces: async () => SPACES.map((uri) => ({ uri, authority: AUTHORITY })),
			},
			log,
		},
	});

	engine = setup.engine;
});

describe("a sweep of every space", () => {
	it("checks four spaces at once, in order", async () => {
		const sweep = engine.sweep();

		await waitForListings(4);

		expect(listed()).toEqual(SPACES.slice(0, 4));

		listings[1]?.finish();
		await waitForListings(5);

		expect(listed()).toEqual(SPACES.slice(0, 5));

		listings[0]?.finish();
		await waitForListings(6);

		for (const listing of listings) listing.finish();

		await sweep;

		expect(listed()).toEqual(SPACES);
	});

	it("leaves room for an urgent check", async () => {
		const sweep = engine.sweep();

		await waitForListings(4);

		const urgent = engine.sweepSpace(URGENT, { urgent: true });

		await waitForListings(5);

		expect(listed()).toEqual([...SPACES.slice(0, 4), URGENT]);

		engine.pause();

		for (const listing of listings) listing.finish();

		await Promise.all([sweep, urgent]);
	});

	it("goes on with the other spaces when one fails", async () => {
		const sweep = engine.sweep();

		await waitForListings(4);
		listings[0]?.fail(new Error("the PDS is down"));
		await waitForListings(5);
		listings[1]?.finish();
		await waitForListings(6);

		for (const listing of listings) listing.finish();

		await sweep;

		const failures = log.mock.calls.filter(([event]) => event === "sweep.failed");

		expect(listed()).toEqual(SPACES);
		expect(failures).toHaveLength(1);
		expect(failures[0]?.[1]).toMatchObject({ space: SPACES[0] });
	});

	it("starts no further checks once the engine pauses", async () => {
		const sweep = engine.sweep();

		await waitForListings(4);
		engine.pause();

		for (const listing of listings) listing.finish();

		await sweep;

		expect(listed()).toEqual(SPACES.slice(0, 4));
	});

	it("doesn't start again while its checks are running", async () => {
		const sweep = engine.sweep();

		await waitForListings(4);
		listings[0]?.fail(new Error("the PDS is down"));
		await waitForListings(5);
		await engine.sweep();

		expect(listings).toHaveLength(5);

		engine.pause();

		for (const listing of listings) listing.finish();

		await sweep;
	});
});
