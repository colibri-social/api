import { nextTid } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	AUTHOR_A,
	AUTHOR_B,
	closeChannelFixture,
	ctx,
	openChannelFixture,
	putMessage,
	SPACE,
	views,
} from "./channel-test-helpers.js";

beforeEach(openChannelFixture);
afterEach(closeChannelFixture);

describe("ChannelViews.messages link previews", () => {
	it("attaches resolved link previews to the message and leaves its parent bare", async () => {
		const tenor = "https://tenor.com/view/touhou-fumo-plushie-plush-hello-gif-21004226";

		const link = {
			index: { byteStart: 0, byteEnd: tenor.length },
			features: [{ $type: "social.colibri.beta.richtext.facet#link", uri: tenor }],
		};

		const requested: string[][] = [];

		ctx.linkEmbeds = {
			peek: () => undefined,
			resolve: async (uris) => {
				requested.push([...uris]);

				return new Map([[tenor, { uri: `${tenor}#fragment`, siteName: "Tenor" }]]);
			},
			settle: async () => {},
		};

		const parent = nextTid();

		await putMessage(parent, { text: tenor, facets: [link] });

		const reply = nextTid();

		await putMessage(reply, {
			text: tenor,
			facets: [link],
			parentAuthor: AUTHOR_A,
			parentRkey: parent,
		});

		const page = await views.messages(SPACE, null, { limit: 10 });
		const replyView = page.messages.find((message) => message.rkey === reply);

		expect(replyView?.embeds).toEqual([expect.objectContaining({ uri: tenor, siteName: "Tenor" })]);
		expect((replyView?.parent as { embeds?: unknown } | undefined)?.embeds).toBeUndefined();
		expect(requested.flat()).toEqual([tenor, tenor]);
	});

	it("attaches resolved link previews to a forwarded body", async () => {
		const post = "https://witchsky.app/profile/did:plc:abc/post/3n3esuzfkh22f";
		const requested: string[][] = [];

		ctx.linkEmbeds = {
			peek: () => undefined,
			resolve: async (uris) => {
				requested.push([...uris]);

				return new Map([[post, { uri: post, siteName: "Witchsky" }]]);
			},
			settle: async () => {},
		};

		await putMessage(nextTid(), {
			text: "",
			forward: {
				source: { space: SPACE, did: AUTHOR_B, rkey: nextTid() },
				createdAt: "2026-11-30T13:49:00.000Z",
				text: post,
				facets: [
					{
						index: { byteStart: 0, byteEnd: post.length },
						features: [{ $type: "social.colibri.beta.richtext.facet#link", uri: post }],
					},
				],
			},
		});

		const page = await views.messages(SPACE, null, { limit: 10 });
		const view = page.messages[0];

		expect(view?.forward?.embeds).toEqual([
			expect.objectContaining({ uri: post, siteName: "Witchsky" }),
		]);

		expect(view?.embeds).toBeUndefined();
		expect(requested.flat()).toEqual([post]);
	});

	it("skips links the author suppressed", async () => {
		const uri = "https://example.test/";
		const requested: string[][] = [];

		ctx.linkEmbeds = {
			peek: () => undefined,
			resolve: async (uris) => {
				requested.push([...uris]);

				return new Map();
			},
			settle: async () => {},
		};

		await putMessage(nextTid(), {
			text: uri,
			facets: [
				{
					index: { byteStart: 0, byteEnd: uri.length },
					features: [{ $type: "social.colibri.beta.richtext.facet#link", uri }],
				},
			],
			suppressedEmbeds: [uri],
		});

		const page = await views.messages(SPACE, null, { limit: 10 });

		expect(page.messages[0]?.embeds).toBeUndefined();
		expect(requested.flat()).toEqual([]);
	});
});

describe("ChannelViews late previews", () => {
	it("returns a page without waiting and names each message whose preview is still loading", async () => {
		const uri = "https://example.test/article";
		const waits: number[] = [];

		ctx.linkEmbeds = {
			peek: () => undefined,
			resolve: async (_uris, waitMs) => {
				waits.push(waitMs);

				return new Map();
			},
			settle: async () => {},
		};

		const rkey = nextTid();

		await putMessage(rkey, {
			text: uri,
			facets: [
				{
					index: { byteStart: 0, byteEnd: uri.length },
					features: [{ $type: "social.colibri.beta.richtext.facet#link", uri }],
				},
			],
		});

		await putMessage(nextTid());

		const late: unknown[] = [];

		const page = await views.messages(
			SPACE,
			null,
			{ limit: 10 },
			{ embedWaitMs: 0, onLatePreviews: (target, unresolved) => late.push({ target, unresolved }) },
		);

		expect(page.messages).toHaveLength(2);
		expect(waits).toEqual([0]);

		expect(late).toEqual([
			{
				target: { space: SPACE, readingSpace: SPACE, author: AUTHOR_A, rkey },
				unresolved: [uri],
			},
		]);
	});
});

describe("ChannelViews late forward previews", () => {
	it("names a message whose forwarded link preview is still loading", async () => {
		const uri = "https://example.test/forwarded";

		ctx.linkEmbeds = {
			peek: () => undefined,
			resolve: async () => new Map(),
			settle: async () => {},
		};

		const rkey = nextTid();

		await putMessage(rkey, {
			text: "",
			forward: {
				source: { space: SPACE, did: AUTHOR_B, rkey: nextTid() },
				text: uri,
				facets: [
					{
						index: { byteStart: 0, byteEnd: uri.length },
						features: [{ $type: "social.colibri.beta.richtext.facet#link", uri }],
					},
				],
			},
		});

		const late: unknown[] = [];

		await views.messages(
			SPACE,
			null,
			{ limit: 10 },
			{ embedWaitMs: 0, onLatePreviews: (target, unresolved) => late.push({ target, unresolved }) },
		);

		expect(late).toEqual([
			{
				target: { space: SPACE, readingSpace: SPACE, author: AUTHOR_A, rkey },
				unresolved: [uri],
			},
		]);
	});
});
