import { COLLECTIONS } from "@colibri-social/lexicons";
import { describe, expect, it } from "vitest";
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
	MEMBER,
	messages,
	OTHER_BRIDGE,
	RANDOM,
	reactions,
	t,
	useBridgesHarness,
} from "./test-helpers.js";

useBridgesHarness();

describe("bridged messages", () => {
	it("writes a message as the community with the remote author attached", async () => {
		const registration = await linked();

		const { rkey } = await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "hello from elsewhere",
			remoteMessage: "remote-msg-1",
		});

		const [row] = await messages();

		expect(row).toMatchObject({
			space: GENERAL,
			author: COMMUNITY,
			rkey,
			text: "hello from elsewhere",
			bridged: {
				registration: registration.id,
				platform: "chat",
				remoteId: "alice-1",
				name: "Alice",
				remoteMessage: "remote-msg-1",
			},
		});
	});

	it("writes one record when a bridge sends the same message again", async () => {
		const registration = await linked();

		const post = () => {
			return t.bridges.postMessage(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				author: ALICE,
				text: "sent twice",
				remoteMessage: "remote-msg-1",
				createdAt: new Date(t.clock.getTime() - 60_000).toISOString(),
			});
		};

		const first = await post();
		const second = await post();

		expect(second.rkey).toBe(first.rkey);
		expect(await messages()).toHaveLength(1);
	});

	it("refuses a channel that is not linked", async () => {
		const registration = await linked();

		await expectFailure(
			t.bridges.postMessage(BRIDGE, {
				...keyOf(registration),
				channel: RANDOM,
				author: ALICE,
				text: "wrong room",
			}),
			"channelNotLinked",
		);

		expect(await messages()).toEqual([]);
	});

	it("refuses a bridge writing through another bridge's registration", async () => {
		const registration = await linked();

		await expectFailure(
			t.bridges.postMessage(OTHER_BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				author: ALICE,
				text: "impostor",
			}),
			"forbidden",
		);
	});

	it("refuses writes while an admin has paused the registration", async () => {
		const registration = await linked();

		await t.bridges.update(keyOf(registration), { enabled: false });

		await expectFailure(
			t.bridges.postMessage(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				author: ALICE,
				text: "paused",
			}),
			"disabled",
		);
	});

	it("keeps a future timestamp from moving a message ahead of now", async () => {
		const registration = await linked();

		await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "from the future",
			createdAt: "2030-01-01T00:00:00.000Z",
		});

		const [row] = await messages();

		expect(row?.createdAt).toBe(t.clock.toISOString());
	});

	it("edits and deletes its own messages", async () => {
		const registration = await linked();

		const { rkey } = await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "first",
		});

		await t.bridges.editMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			rkey,
			text: "second",
		});

		const [edited] = await messages();

		expect(edited?.text).toBe("second");
		expect(edited?.updatedAt).toBe(t.clock.toISOString());
		expect(edited?.bridged?.remoteId).toBe("alice-1");

		await t.bridges.deleteMessage(BRIDGE, { ...keyOf(registration), channel: GENERAL, rkey });
		expect(await messages()).toEqual([]);
	});

	it("refuses to edit a community message that no bridge wrote", async () => {
		const registration = await linked();

		const { rkey } = await t.writer.put(COMMUNITY, {
			space: GENERAL,
			collection: "social.colibri.beta.message",
			record: {
				$type: "social.colibri.beta.message",
				text: "an announcement",
				createdAt: t.clock.toISOString(),
			},
		});

		await expectFailure(
			t.bridges.editMessage(BRIDGE, { ...keyOf(registration), channel: GENERAL, rkey, text: "x" }),
			"notBridged",
		);
	});

	it("stops accepting writes once the registration is revoked", async () => {
		const registration = await linked();

		await t.bridges.revoke(keyOf(registration));

		expect(await t.bridges.registrationsHeldBy(BRIDGE)).toEqual([]);

		await expectFailure(
			t.bridges.postMessage(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				author: ALICE,
				text: "too late",
			}),
			"registrationNotFound",
		);
	});

	it("rate limits a registration that writes too quickly", async () => {
		t.bridges = createBridges({ capacity: 2, refillPerSecond: 0 });

		const registration = await linked();

		const post = () => {
			return t.bridges.postMessage(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				author: ALICE,
				text: "spam",
			});
		};

		await post();
		await post();
		await expectFailure(post(), "rateLimited");
	});
});

describe("bridged reactions", () => {
	it("counts two remote people reacting with the same emoji separately", async () => {
		const registration = await linked();

		const { rkey } = await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "react to me",
		});

		const target = { did: COMMUNITY, rkey };

		await t.bridges.addReaction(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			target,
			emoji: "👍",
		});

		await t.bridges.addReaction(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: BOB,
			target,
			emoji: "👍",
		});

		const rows = await reactions();

		expect(rows.map((row) => row.bridgedFrom).sort()).toEqual([
			`${registration.id} alice-1`,
			`${registration.id} bob-1`,
		]);
	});

	it("refuses the same person reacting twice with one emoji, then removes the reaction", async () => {
		const registration = await linked();

		const { rkey } = await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "react to me",
		});

		const reaction = {
			...keyOf(registration),
			channel: GENERAL,
			author: BOB,
			target: { did: COMMUNITY, rkey },
			emoji: "🎉",
		};

		const added = await t.bridges.addReaction(BRIDGE, reaction);

		await expectFailure(t.bridges.addReaction(BRIDGE, reaction), "alreadyReacted");

		const removed = await t.bridges.removeReaction(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			rkey: added.rkey,
		});

		expect(removed.emoji).toBe("🎉");
		expect(await reactions()).toEqual([]);
	});
});

describe("bridged record uris", () => {
	const reactionRecords = () => {
		return t.database.db
			.select()
			.from(t.database.tables.records)
			.then((rows) => rows.filter((row) => row.collection === COLLECTIONS.reaction));
	};

	it("writes a reaction with both the target reference and its uri", async () => {
		const registration = await linked();

		const { rkey } = await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "react to me",
		});

		const uri = `${GENERAL}/${COMMUNITY}/${COLLECTIONS.message}/${rkey}`;

		const added = await t.bridges.addReaction(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: BOB,
			target: { did: MEMBER, rkey: "3lkwrongtarget" },
			uri,
			emoji: "👍",
		});

		expect(added).toMatchObject({ target: { did: COMMUNITY, rkey }, uri });

		const [record] = await reactionRecords();

		expect(record?.value).toMatchObject({ target: { did: COMMUNITY, rkey }, uri });

		const [row] = await reactions();

		expect(row).toMatchObject({ targetAuthor: COMMUNITY, targetRkey: rkey });

		const removed = await t.bridges.removeReaction(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			rkey: added.rkey,
		});

		expect(removed).toMatchObject({ target: { did: COMMUNITY, rkey }, uri });
	});

	it("ignores a reaction uri that points into another channel", async () => {
		const registration = await linked();
		const target = { did: COMMUNITY, rkey: "3lkrightarget" };

		const added = await t.bridges.addReaction(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: BOB,
			target,
			uri: `${RANDOM}/${COMMUNITY}/${COLLECTIONS.message}/3lkwrongtarget`,
			emoji: "👍",
		});

		expect(added).toMatchObject({
			target,
			uri: `${GENERAL}/${COMMUNITY}/${COLLECTIONS.message}/${target.rkey}`,
		});
	});

	it("writes a reply with both the parent reference and its uri", async () => {
		const registration = await linked();
		const parent = { did: MEMBER, rkey: "3lkparent0001" };

		await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "replying",
			parent,
		});

		const [row] = await messages();

		expect(row).toMatchObject({ parentAuthor: MEMBER, parentRkey: parent.rkey });

		const [record] = await t.database.db
			.select()
			.from(t.database.tables.records)
			.then((rows) => rows.filter((entry) => entry.collection === COLLECTIONS.message));

		expect(record?.value).toMatchObject({
			parent,
			parentUri: `${GENERAL}/${MEMBER}/${COLLECTIONS.message}/${parent.rkey}`,
		});
	});
});
