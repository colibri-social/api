import { COLLECTIONS, SELF } from "@colibri-social/lexicons";
import { describe, expect, it } from "vitest";
import {
	ALICE,
	BRIDGE,
	COMMUNITY,
	expectFailure,
	GENERAL,
	keyOf,
	linked,
	messages,
	OTHER_BRIDGE,
	openThread,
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

	it("leaves earlier messages and threads as they were posted", async () => {
		const registration = await linked();
		const old = blob(OLD_CID);

		await t.bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: { ...ALICE, avatar: old },
			text: "alice",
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

		t.pdsCalls.length = 0;

		const replaced = await t.bridges.replaceAvatar(BRIDGE, {
			...keyOf(registration),
			remoteId: "alice-1",
			avatar: blob(NEW_CID),
		});

		expect(replaced).toEqual({ messages: [], threads: [] });
		expect(t.pdsCalls).toEqual([]);

		const [row] = await messages();
		const threadRecord = await t.writer.currentRecord(COMMUNITY, thread, COLLECTIONS.thread, SELF);

		expect(row?.bridged?.avatar).toMatchObject({ ref: { $link: OLD_CID } });
		expect(threadRecord?.bridged).toMatchObject({ avatar: { ref: { $link: OLD_CID } } });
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
});
