import { nextTid, tidPlus } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	AUTHOR_A,
	AUTHOR_B,
	closeChannelFixture,
	openChannelFixture,
	putMessage,
	putMovedLabel,
	putThread,
	SECOND_THREAD,
	SECOND_THREAD_SKEY,
	SPACE,
	THREAD,
	views,
} from "./channel-test-helpers.js";

beforeEach(openChannelFixture);
afterEach(closeChannelFixture);

describe("ChannelViews.messages with moved messages", () => {
	it("withholds a moved message from the space it came from", async () => {
		const rkeys = [nextTid(), nextTid()];

		for (const rkey of rkeys) await putMessage(rkey);

		await putThread();
		await putMovedLabel(rkeys[0] as string, THREAD, nextTid());

		const page = await views.messages(SPACE, null, { limit: 10 });

		expect(page.messages.map((message) => message.rkey)).toEqual([rkeys[1]]);
	});

	it("serves moved messages in their destination at the move, in their source order", async () => {
		const older = nextTid();
		const newer = nextTid();

		await putMessage(older);
		await putMessage(newer);
		await putThread();

		const native = nextTid();

		await putMessage(native, { space: THREAD });

		const batch = nextTid();

		await putMovedLabel(newer, THREAD, batch);
		await putMovedLabel(older, THREAD, batch);

		const page = await views.messages(THREAD, null, { limit: 10, reverse: true });

		expect(page.messages.map((message) => message.rkey)).toEqual([native, older, newer]);
		expect(page.messages.map((message) => message.channel)).toEqual([THREAD, SPACE, SPACE]);
		expect(page.messages[1]?.placement).toBe(batch);
		expect(page.messages[2]?.placement).toBe(tidPlus(batch, 1));
	});

	it("pages a moved message that lands before the newest page", async () => {
		const older = nextTid();

		await putMessage(older);
		await putThread();

		const first = nextTid();
		const batch = nextTid();
		const natives = [first, nextTid(), nextTid()];

		for (const rkey of natives) await putMessage(rkey, { space: THREAD });

		await putMovedLabel(older, THREAD, batch);

		const newest = await views.messages(THREAD, null, { limit: 2 });

		expect(newest.messages.map((message) => message.rkey)).toEqual([natives[2], natives[1]]);
		expect(newest.cursor).toBe(natives[1]);

		const next = await views.messages(THREAD, null, { limit: 2, cursor: newest.cursor });

		expect(next.messages.map((message) => message.rkey)).toEqual([older, natives[0]]);
		expect(next.cursor).toBeUndefined();
	});

	it("places a message moved after the newest message at the bottom", async () => {
		const older = nextTid();

		await putMessage(older);
		await putThread();

		const natives = [nextTid(), nextTid()];

		for (const rkey of natives) await putMessage(rkey, { space: THREAD });

		await putMovedLabel(older, THREAD, nextTid());

		const page = await views.messages(THREAD, null, { limit: 10 });

		expect(page.messages.map((message) => message.rkey)).toEqual([older, natives[1], natives[0]]);
	});

	it("puts a message moved back at its original position", async () => {
		const rkeys = [nextTid(), nextTid(), nextTid()];

		for (const rkey of rkeys) await putMessage(rkey);

		await putThread();
		await putMovedLabel(rkeys[0] as string, THREAD, nextTid());
		await putMovedLabel(rkeys[0] as string, THREAD, nextTid(), { negated: true });

		const page = await views.messages(SPACE, null, { limit: 10 });

		expect(page.messages.map((message) => message.rkey)).toEqual([...rkeys].reverse());
	});

	it("follows the newest move when a message is moved on to a second thread", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putThread();
		await putThread({ space: SECOND_THREAD, skey: SECOND_THREAD_SKEY });
		await putMovedLabel(rkey, THREAD, nextTid());
		await putMovedLabel(rkey, SECOND_THREAD, nextTid());

		const first = await views.messages(THREAD, null, { limit: 10 });

		expect(first.messages).toEqual([]);

		const second = await views.messages(SECOND_THREAD, null, { limit: 10 });

		expect(second.messages.map((message) => message.rkey)).toEqual([rkey]);

		const source = await views.messages(SPACE, null, { limit: 10 });

		expect(source.messages).toEqual([]);
	});

	it("keeps a message whose move was retracted", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putThread();
		await putMovedLabel(rkey, THREAD, nextTid());
		await putMovedLabel(rkey, THREAD, nextTid(), { negated: true });

		const source = await views.messages(SPACE, null, { limit: 10 });

		expect(source.messages.map((message) => message.rkey)).toEqual([rkey]);

		const destination = await views.messages(THREAD, null, { limit: 10 });

		expect(destination.messages).toEqual([]);
	});

	it("resolves the parent of a reply to a message moved in", async () => {
		const original = nextTid();

		await putMessage(original, { text: "moved here" });
		await putThread();
		await putMovedLabel(original, THREAD, nextTid());

		const reply = nextTid();

		await putMessage(reply, {
			space: THREAD,
			author: AUTHOR_B,
			parentAuthor: AUTHOR_A,
			parentRkey: original,
		});

		const page = await views.messages(THREAD, null, { limit: 10 });
		const answer = page.messages.find((message) => message.rkey === reply);

		expect(answer?.parent).toMatchObject({
			$type: "social.colibri.beta.channel.defs#messageView",
			rkey: original,
			text: "moved here",
		});
	});

	it("centres a page on a moved message by its record key", async () => {
		const original = nextTid();

		await putMessage(original);
		await putThread();

		const natives = [nextTid(), nextTid()];

		for (const rkey of natives) await putMessage(rkey, { space: THREAD });

		await putMovedLabel(original, THREAD, nextTid());

		const page = await views.messages(THREAD, null, { limit: 3, around: original });

		expect(page.messages.map((message) => message.rkey)).toEqual([original, natives[1]]);
		expect(page.forwardCursor).toBeUndefined();
	});
});
