import { COLLECTIONS, SELF } from "@colibri-social/lexicons";
import { describe, expect, it } from "vitest";
import {
	ADMIN,
	ALICE,
	BOB,
	BRIDGE,
	COMMUNITY,
	expectFailure,
	GENERAL,
	keyOf,
	linked,
	messages,
	OTHER_BRIDGE,
	openThread,
	paired,
	RANDOM,
	REMOTE,
	t,
	useBridgesHarness,
} from "./test-helpers.js";

useBridgesHarness();

describe("avatar replacement", () => {
	const OLD_CID = "bafkreif62j6x5eug3jub6ympnpsoqzzz5wrqnvxzrna4c4watqfkdxms4e";
	const NEW_CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiibsojllbf5xhqzy6a";

	const blob = (link: string) => {
		return {
			$type: "blob" as const,
			ref: { $link: link },
			mimeType: "image/png",
			size: 1,
		};
	};

	it("swaps one author's avatar on their messages and threads", async () => {
		const registration = await linked();
		const old = blob(OLD_CID);

		await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: { ...ALICE, avatar: old },
			text: "alice",
		});

		await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: { ...BOB, avatar: old },
			text: "bob",
		});

		const thread = await openThread("3lkthread0010", GENERAL, {
			bridged: {
				registration: registration.id,
				platform: "chat",
				remoteId: "alice-1",
				name: "Alice",
				avatar: old,
			},
		});

		const replaced = await t.bridges.replaceAvatar(BRIDGE, {
			...keyOf(registration),
			remoteId: "alice-1",
			avatar: blob(NEW_CID),
		});

		expect(replaced.messages).toHaveLength(1);
		expect(replaced.threads).toEqual([thread]);

		const rows = await messages();

		expect(rows.find((row) => row.text === "alice")?.bridged?.avatar).toMatchObject({
			ref: { $link: NEW_CID },
		});

		expect(rows.find((row) => row.text === "bob")?.bridged?.avatar).toMatchObject({
			ref: { $link: OLD_CID },
		});

		const threadRecord = await t.writer.currentRecord(COMMUNITY, thread, COLLECTIONS.thread, SELF);

		expect(threadRecord?.bridged).toMatchObject({ avatar: { ref: { $link: NEW_CID } } });
	});

	it("rewrites one batch per channel and leaves other registrations alone", async () => {
		const registration = await t.bridges.update(keyOf(await paired()), {
			links: [
				{ channel: GENERAL, remoteRoom: "room-1", remoteName: "general" },
				{ channel: RANDOM, remoteRoom: "room-2", remoteName: "random" },
			],
		});

		const { code } = await t.bridges.createPairing(BRIDGE, {
			...REMOTE,
			remoteSpace: "server-2",
		});

		const other = await t.bridges.update(
			keyOf(await t.bridges.redeemPairing(COMMUNITY, ADMIN, code)),
			{
				links: [{ channel: GENERAL, remoteRoom: "room-3", remoteName: "general" }],
			},
		);

		for (const channel of [GENERAL, GENERAL, RANDOM]) {
			await t.bridges.postMessage(BRIDGE, {
				...keyOf(registration),
				channel,
				author: { ...ALICE, avatar: blob(OLD_CID) },
				text: "alice",
			});
		}

		await t.bridges.postMessage(BRIDGE, {
			...keyOf(other),
			channel: GENERAL,
			author: { ...ALICE, avatar: blob(OLD_CID) },
			text: "elsewhere",
		});

		t.pdsCalls.length = 0;

		const replaced = await t.bridges.replaceAvatar(BRIDGE, {
			...keyOf(registration),
			remoteId: "alice-1",
			avatar: blob(NEW_CID),
		});

		expect(replaced.messages).toHaveLength(3);
		expect(t.pdsCalls).toEqual(["applyWrites", "applyWrites"]);

		const rows = await messages();

		expect(rows.find((row) => row.text === "elsewhere")?.bridged?.avatar).toMatchObject({
			ref: { $link: OLD_CID },
		});
	});

	it("removes the avatar when none is given and skips records already up to date", async () => {
		const registration = await linked();

		await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: { ...ALICE, avatar: blob(OLD_CID) },
			text: "alice",
		});

		const removed = await t.bridges.replaceAvatar(BRIDGE, {
			...keyOf(registration),
			remoteId: "alice-1",
		});

		const again = await t.bridges.replaceAvatar(BRIDGE, {
			...keyOf(registration),
			remoteId: "alice-1",
		});

		expect(removed.messages).toHaveLength(1);
		expect(again.messages).toEqual([]);

		const [row] = await messages();

		expect(row?.bridged).not.toHaveProperty("avatar");
	});

	it("refuses a bridge that does not hold the registration", async () => {
		const registration = await linked();

		await expectFailure(
			t.bridges.replaceAvatar(OTHER_BRIDGE, { ...keyOf(registration), remoteId: "alice-1" }),
			"forbidden",
		);
	});

	it("posts without the avatar when the host lost its blob", async () => {
		const registration = await linked();

		t.missingBlobs.add(OLD_CID);

		const written = await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: { ...ALICE, avatar: blob(OLD_CID) },
			text: "alice",
		});

		const [row] = await messages();

		expect(written.avatarDropped).toBe(true);

		expect(row?.text).toBe("alice");
		expect(row?.bridged).not.toHaveProperty("avatar");
	});

	it("reports a replacement avatar the host doesn't hold", async () => {
		const registration = await linked();

		await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: { ...ALICE, avatar: blob(OLD_CID) },
			text: "alice",
		});

		t.missingBlobs.add(NEW_CID);

		await expectFailure(
			t.bridges.replaceAvatar(BRIDGE, {
				...keyOf(registration),
				remoteId: "alice-1",
				avatar: blob(NEW_CID),
			}),
			"blobNotFound",
		);
	});
});
