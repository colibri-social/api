import { COLLECTIONS } from "@colibri-social/lexicons";
import { applyChange } from "@colibri-social/projections";
import { describe, expect, it } from "vitest";
import {
	ADMIN,
	ALICE,
	BRIDGE,
	COMMUNITY,
	expectFailure,
	GENERAL,
	installed,
	keyOf,
	linked,
	MEMBER,
	messages,
	OTHER_BRIDGE,
	openThread,
	RANDOM,
	t,
	useBridgesHarness,
} from "./test-helpers.js";

useBridgesHarness();

describe("bridged threads", () => {
	it("writes into a thread beside a linked channel", async () => {
		const registration = await linked();
		const thread = await openThread("3lkthread0001", GENERAL);

		await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: thread,
			author: ALICE,
			text: "in a thread",
		});

		expect(await t.bridges.mayRead(BRIDGE, thread)).toBe(true);

		const [row] = await messages();

		expect(row).toMatchObject({ space: thread, author: COMMUNITY });
	});

	it("refuses private threads and threads beside unlinked channels", async () => {
		const registration = await linked();
		const secret = await openThread("3lkthread0002", GENERAL, { visibleToMembers: [ADMIN] });
		const elsewhere = await openThread("3lkthread0003", RANDOM);

		for (const channel of [secret, elsewhere]) {
			expect(await t.bridges.mayRead(BRIDGE, channel)).toBe(false);

			await expectFailure(
				t.bridges.postMessage(BRIDGE, {
					...keyOf(registration),
					channel,
					author: ALICE,
					text: "x",
				}),
				"channelNotLinked",
			);
		}
	});

	it("opens threads only beside a linked channel, never inside a thread", async () => {
		const registration = await linked();
		const thread = await openThread("3lkthread0004", GENERAL);

		expect((await t.bridges.threadOpener(BRIDGE, keyOf(registration), GENERAL)).id).toBe(
			registration.id,
		);

		await expectFailure(
			t.bridges.threadOpener(BRIDGE, keyOf(registration), thread),
			"channelNotLinked",
		);

		await expectFailure(
			t.bridges.threadOpener(BRIDGE, keyOf(registration), GENERAL, {
				did: COMMUNITY,
				rkey: "3lkmissing001",
			}),
			"messageNotFound",
		);
	});

	it("opens threads beside an open channel", async () => {
		const registration = await t.bridges.update(keyOf(await installed()), { channels: [GENERAL] });
		const thread = await openThread("3lkthread0007", GENERAL);

		expect((await t.bridges.threadOpener(BRIDGE, keyOf(registration), GENERAL)).id).toBe(
			registration.id,
		);

		await expectFailure(
			t.bridges.threadOpener(BRIDGE, keyOf(registration), RANDOM),
			"channelNotLinked",
		);

		await expectFailure(
			t.bridges.threadOpener(BRIDGE, keyOf(registration), thread),
			"channelNotLinked",
		);
	});

	it("changes only threads opened for the calling registration", async () => {
		const registration = await linked();

		const own = await openThread("3lkthread0005", GENERAL, {
			bridged: { registration: registration.id, platform: "chat", remoteId: "t-1", name: "Alice" },
		});

		const members = await openThread("3lkthread0006", GENERAL);

		expect((await t.bridges.ownThread(BRIDGE, keyOf(registration), own)).record.name).toBe(
			"3lkthread0005",
		);

		await expectFailure(t.bridges.ownThread(BRIDGE, keyOf(registration), members), "notBridged");

		await expectFailure(
			t.bridges.ownThread(BRIDGE, keyOf(registration), GENERAL),
			"threadNotFound",
		);

		await expectFailure(t.bridges.ownThread(OTHER_BRIDGE, keyOf(registration), own), "forbidden");
	});
});

describe("moderation mirroring", () => {
	const memberMessage = async () => {
		await applyChange(
			{ db: t.database.db, tables: t.database.tables, now: () => t.clock.toISOString() },
			{
				space: GENERAL,
				author: MEMBER,
				puts: [
					{
						collection: COLLECTIONS.message,
						rkey: "3lkmember0001",
						cid: "bafymember",
						value: { $type: COLLECTIONS.message, text: "hi", createdAt: t.clock.toISOString() },
					},
				],
				deletes: [],
			},
		);

		return { did: MEMBER, rkey: "3lkmember0001" };
	};

	it("refuses to hide messages until an admin turns mirroring on", async () => {
		const registration = await linked();
		const subject = await memberMessage();
		const input = { ...keyOf(registration), channel: GENERAL, subject };

		await expectFailure(t.bridges.hideable(BRIDGE, input), "moderationMirrorOff");

		const mirrored = await t.bridges.update(keyOf(registration), { mirrorModeration: true });

		expect(mirrored.mirrorModeration).toBe(true);
		expect((await t.bridges.hideable(BRIDGE, input)).id).toBe(registration.id);
	});

	it("refuses to hide community messages and messages that do not exist", async () => {
		const registration = await linked();

		await t.bridges.update(keyOf(registration), { mirrorModeration: true });

		const { rkey } = await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "relayed",
		});

		await expectFailure(
			t.bridges.hideable(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				subject: { did: COMMUNITY, rkey },
			}),
			"notBridged",
		);

		await expectFailure(
			t.bridges.hideable(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				subject: { did: MEMBER, rkey: "3lkmissing001" },
			}),
			"recordNotFound",
		);
	});
});
