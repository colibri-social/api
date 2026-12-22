import { tidAt, tidPlus, tidTime } from "@colibri-social/space";
import { describe, expect, it } from "vitest";
import { CommunityLoader } from "../loader.js";
import { type BridgeRegistration, Bridges } from "./index.js";
import {
	ALICE,
	BOB,
	BRIDGE,
	COMMUNITY,
	createBridges,
	expectFailure,
	GENERAL,
	keyOf,
	linked,
	messages,
	paired,
	t,
	useBridgesHarness,
} from "./test-helpers.js";

useBridgesHarness();

describe("history import", () => {
	const SINCE = "2026-09-01T00:00:00.000Z";

	const requested = async (since?: string): Promise<BridgeRegistration> => {
		const registration = await paired();

		return t.bridges.update(keyOf(registration), {
			links: [
				{
					channel: GENERAL,
					remoteRoom: "room-1",
					remoteName: "general",
					backfill: { ...(since ? { since } : {}), requestedAt: t.clock.toISOString() },
				},
			],
		});
	};

	const earlier = (remoteMessage: string, createdAt: string) => {
		return {
			author: ALICE,
			text: `sent ${createdAt}`,
			remoteMessage,
			createdAt,
		};
	};

	it("writes imported messages at their original time, ordered among live ones", async () => {
		const registration = await requested(SINCE);

		const live = await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: BOB,
			text: "live",
		});

		const results = await t.bridges.importMessages(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			messages: [
				earlier("old-1", "2026-09-05T08:00:00.000Z"),
				earlier("old-2", "2026-09-10T08:00:00.000Z"),
			],
		});

		const [first, second] = results.map((result) => result.rkey);

		expect(results.map((result) => result.remoteMessage)).toEqual(["old-1", "old-2"]);
		expect(first && second && first < second && second < live.rkey).toBe(true);

		const rows = await messages();

		expect(rows.find((row) => row.rkey === first)).toMatchObject({
			createdAt: "2026-09-05T08:00:00.000Z",
			bridged: { remoteMessage: "old-1", imported: true },
		});
	});

	it("keeps one record when the same message is imported twice", async () => {
		const registration = await requested();

		const input = {
			...keyOf(registration),
			channel: GENERAL,
			messages: [earlier("old-1", "2020-01-01T00:00:00.000Z")],
		};

		const [first] = await t.bridges.importMessages(BRIDGE, input);
		const [again] = await t.bridges.importMessages(BRIDGE, input);

		expect(again?.rkey).toBe(first?.rkey);
		expect(await messages()).toHaveLength(1);
	});

	it("writes a whole import request to the host in one commit", async () => {
		const registration = await requested();

		t.pdsCalls.length = 0;

		await t.bridges.importMessages(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			messages: [
				earlier("old-1", "2026-09-05T08:00:00.000Z"),
				earlier("old-2", "2026-09-06T08:00:00.000Z"),
				earlier("old-3", "2026-09-07T08:00:00.000Z"),
			],
		});

		expect(t.pdsCalls).toEqual(["applyWrites"]);
		expect(await messages()).toHaveLength(3);
	});

	it("updates messages it already imported instead of creating them again", async () => {
		const registration = await requested();

		t.pdsCalls.length = 0;

		const input = {
			...keyOf(registration),
			channel: GENERAL,
			messages: [earlier("old-1", "2020-01-01T00:00:00.000Z")],
		};

		await t.bridges.importMessages(BRIDGE, input);
		await t.bridges.importMessages(BRIDGE, input);

		expect(t.pdsCalls).toEqual(["applyWrites", "applyWrites"]);
	});

	it("falls back to one write per message when the host refuses the batch", async () => {
		const lost = "bafkreif62j6x5eug3jub6ympnpsoqzzz5wrqnvxzrna4c4watqfkdxms4e";

		t.missingBlobs.add(lost);

		const registration = await requested();

		t.pdsCalls.length = 0;

		const results = await t.bridges.importMessages(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			messages: [
				{
					...earlier("old-1", "2026-09-05T08:00:00.000Z"),
					author: {
						...ALICE,
						avatar: {
							$type: "blob" as const,
							ref: { $link: lost },
							mimeType: "image/png",
							size: 1,
						},
					},
				},
				earlier("old-2", "2026-09-06T08:00:00.000Z"),
			],
		});

		expect(t.pdsCalls[0]).toBe("applyWrites");
		expect(t.pdsCalls.slice(1).every((call) => call === "putRecord")).toBe(true);

		const rows = await messages();

		expect(rows).toHaveLength(2);

		expect(rows.find((row) => row.bridged?.remoteMessage === "old-1")?.bridged).not.toHaveProperty(
			"avatar",
		);

		expect(results.map((result) => [result.remoteMessage, result.avatarDropped])).toEqual([
			["old-1", true],
			["old-2", undefined],
		]);
	});

	it("moves a message to the same nearby key each time the host refuses its own", async () => {
		const registration = await requested();
		const createdAt = "2026-09-05T08:00:00.000Z";
		const refused = tidAt(createdAt, `${registration.id} old-1`);

		t.refusedKeys.add(refused);
		t.refusedKeys.add(tidPlus(refused, 1));

		const input = {
			...keyOf(registration),
			channel: GENERAL,
			messages: [earlier("old-1", createdAt), earlier("old-2", "2026-09-06T08:00:00.000Z")],
		};

		const first = await t.bridges.importMessages(BRIDGE, input);
		const again = await t.bridges.importMessages(BRIDGE, input);
		const rkey = first[0]?.rkey ?? "";

		expect(t.refusedKeys.has(rkey)).toBe(false);
		expect(Math.abs((tidTime(rkey) ?? 0) - Date.parse(createdAt))).toBeLessThan(2000);
		expect(again).toEqual(first);
		expect(await messages()).toHaveLength(2);
	});

	it("refuses an import no admin asked for", async () => {
		const registration = await linked();

		await expectFailure(
			t.bridges.importMessages(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				messages: [earlier("old-1", "2026-09-05T08:00:00.000Z")],
			}),
			"backfillNotRequested",
		);
	});

	it("refuses messages outside the requested range", async () => {
		const registration = await requested(SINCE);

		const importing = (createdAt: string) => {
			return t.bridges.importMessages(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				messages: [earlier("old-1", createdAt)],
			});
		};

		await expectFailure(importing("2026-08-31T23:59:59.000Z"), "outsideBackfillRange");
		await expectFailure(importing("2026-09-24T12:00:01.000Z"), "outsideBackfillRange");
		expect(await messages()).toHaveLength(0);
	});

	it("tells the bridge when the import budget refills", async () => {
		t.bridges = createBridges(undefined, { capacity: 4, refillPerSecond: 0.5 });

		const registration = await requested();

		const importing = (count: number) => {
			return t.bridges.importMessages(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				messages: Array.from({ length: count }, (_, index) =>
					earlier(`refill-${count}-${index}`, "2026-09-05T08:00:00.000Z"),
				),
			});
		};

		await importing(3);

		await expect(importing(3)).rejects.toMatchObject({
			failure: "rateLimited",
			retryAfterSeconds: 4,
		});
	});

	it("charges blob uploads to a per-community budget", async () => {
		t.bridges = createBridges(undefined, undefined, { capacity: 2, refillPerSecond: 0.25 });

		const registration = await linked();

		const upload = () => {
			return t.bridges.uploadBlob(BRIDGE, keyOf(registration), new Uint8Array([1]), "image/png");
		};

		await upload();
		await upload();
		await expect(upload()).rejects.toMatchObject({ failure: "rateLimited", retryAfterSeconds: 4 });
	});

	it("charges imports to their own budget", async () => {
		t.bridges = createBridges(
			{ capacity: 1, refillPerSecond: 0 },
			{ capacity: 3, refillPerSecond: 0 },
		);

		const registration = await requested();

		const importing = (count: number) => {
			return t.bridges.importMessages(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				messages: Array.from({ length: count }, (_, index) =>
					earlier(`old-${count}-${index}`, "2026-09-05T08:00:00.000Z"),
				),
			});
		};

		await importing(3);
		await expectFailure(importing(1), "rateLimited");
		await expect(importing(1)).rejects.toMatchObject({ retryAfterSeconds: 60 });

		await expect(
			t.bridges.postMessage(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				author: BOB,
				text: "live",
			}),
		).resolves.toMatchObject({ rkey: expect.any(String) });
	});

	it("gives communities with a rate limit key a larger import budget", async () => {
		let keyed = true;

		t.bridges = new Bridges({
			db: t.database.db,
			tables: t.database.tables,
			loader: new CommunityLoader({ db: t.database.db, tables: t.database.tables }),
			writer: t.writer,
			now: () => t.clock,
			importRateLimit: { capacity: 1, refillPerSecond: 0 },
			keyedImportRateLimit: { capacity: 3, refillPerSecond: 0 },
			hasRateLimitKey: async (community) => keyed && community === COMMUNITY,
		});

		const registration = await requested();

		const importing = (label: string, count: number) => {
			return t.bridges.importMessages(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				messages: Array.from({ length: count }, (_, index) =>
					earlier(`${label}-${index}`, "2026-09-05T08:00:00.000Z"),
				),
			});
		};

		await importing("keyed", 3);
		await expectFailure(importing("over", 1), "rateLimited");

		keyed = false;

		await importing("plain", 1);
		await expectFailure(importing("plain-over", 1), "rateLimited");
	});

	it("shows progress only for the import currently requested", async () => {
		const registration = await requested(SINCE);

		const report = {
			...keyOf(registration),
			channel: GENERAL,
			requestedAt: t.clock.toISOString(),
			state: "running" as const,
			imported: 40,
			from: SINCE,
			until: t.clock.toISOString(),
			reached: "2026-09-12T00:00:00.000Z",
		};

		await t.bridges.reportBackfill(BRIDGE, report);

		expect(await t.bridges.backfills(registration)).toEqual([
			expect.objectContaining({ channel: GENERAL, imported: 40, state: "running" }),
		]);

		await expectFailure(
			t.bridges.reportBackfill(BRIDGE, { ...report, requestedAt: SINCE }),
			"backfillNotRequested",
		);

		t.clock = new Date("2026-09-25T12:00:00.000Z");

		const again = await t.bridges.update(keyOf(registration), {
			links: [
				{
					channel: GENERAL,
					remoteRoom: "room-1",
					remoteName: "general",
					backfill: { since: SINCE, requestedAt: t.clock.toISOString() },
				},
			],
		});

		expect(await t.bridges.backfills(again)).toEqual([]);
	});

	it("keeps why an import failed until the bridge reports again", async () => {
		const registration = await requested(SINCE);

		const report = {
			...keyOf(registration),
			channel: GENERAL,
			requestedAt: t.clock.toISOString(),
			state: "failed" as const,
			imported: 0,
			from: SINCE,
			until: t.clock.toISOString(),
			failure: "noAccess" as const,
		};

		await t.bridges.reportBackfill(BRIDGE, report);

		expect(await t.bridges.backfills(registration)).toEqual([
			expect.objectContaining({ state: "failed", failure: "noAccess" }),
		]);

		const { failure: _failure, ...running } = report;

		await t.bridges.reportBackfill(BRIDGE, { ...running, state: "running" });

		expect(await t.bridges.backfills(registration)).toEqual([
			expect.objectContaining({ state: "running", failure: null }),
		]);
	});

	it("keeps why an import covers a shorter range", async () => {
		const registration = await requested(SINCE);

		await t.bridges.reportBackfill(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			requestedAt: t.clock.toISOString(),
			state: "running",
			imported: 0,
			from: SINCE,
			until: t.clock.toISOString(),
			limit: "messages",
		});

		expect(await t.bridges.backfills(registration)).toEqual([
			expect.objectContaining({ state: "running", limit: "messages" }),
		]);
	});

	describe("stored progress", () => {
		const reportFor = (registration: BridgeRegistration) => {
			return {
				...keyOf(registration),
				channel: GENERAL,
				requestedAt: t.clock.toISOString(),
				state: "running" as const,
				imported: 40,
				from: SINCE,
				until: t.clock.toISOString(),
			};
		};

		const storedChannels = async () => {
			const rows = await t.database.db.select().from(t.database.tables.bridgeBackfills);

			return rows.map((row) => ({ channel: row.channel, requestedAt: row.requestedAt }));
		};

		it("keeps the progress of the import a link still asks for", async () => {
			const registration = await requested(SINCE);

			await t.bridges.reportBackfill(BRIDGE, reportFor(registration));

			await t.bridges.update(keyOf(registration), {
				links: registration.links,
				enabled: false,
			});

			expect(await storedChannels()).toEqual([
				{ channel: GENERAL, requestedAt: t.clock.toISOString() },
			]);
		});

		it("drops the progress when an admin asks for a new import", async () => {
			const registration = await requested(SINCE);

			await t.bridges.reportBackfill(BRIDGE, reportFor(registration));

			t.clock = new Date("2026-09-25T12:00:00.000Z");

			await t.bridges.update(keyOf(registration), {
				links: [
					{
						channel: GENERAL,
						remoteRoom: "room-1",
						remoteName: "general",
						backfill: { since: SINCE, requestedAt: t.clock.toISOString() },
					},
				],
			});

			expect(await storedChannels()).toEqual([]);
		});

		it("drops the progress when an admin unlinks the channel", async () => {
			const registration = await requested(SINCE);

			await t.bridges.reportBackfill(BRIDGE, reportFor(registration));
			await t.bridges.update(keyOf(registration), { links: [] });

			expect(await storedChannels()).toEqual([]);
		});

		it("drops the progress when the registration is revoked", async () => {
			const registration = await requested(SINCE);

			await t.bridges.reportBackfill(BRIDGE, reportFor(registration));
			await t.bridges.revoke(keyOf(registration));

			expect(await storedChannels()).toEqual([]);
		});
	});
});
