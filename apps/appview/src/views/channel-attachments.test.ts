import type { social } from "@colibri-social/lexicons";
import { nextTid } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyMediaGrant } from "../media-token.js";
import {
	ATTACHMENT_CID,
	closeChannelFixture,
	ctx,
	openChannelFixture,
	putMessage,
	putMovedLabel,
	putThread,
	SPACE,
	THREAD,
	VIEWER,
	views,
} from "./channel-test-helpers.js";

beforeEach(openChannelFixture);
afterEach(closeChannelFixture);

describe("ChannelViews attachments", () => {
	it("builds a blob url from an attachment stored in json form", async () => {
		const rkey = nextTid();

		await putMessage(rkey, {
			attachments: [
				{
					name: "shot.png",
					blob: {
						$type: "blob",
						ref: { $link: ATTACHMENT_CID },
						mimeType: "image/png",
						size: 1234,
					},
				},
			],
		});

		const { messages } = await views.messages(SPACE, null, { limit: 1 });
		const [attachment] = messages[0]?.attachments ?? [];

		expect(attachment?.name).toBe("shot.png");
		expect(attachment?.mimeType).toBe("image/png");
		expect(attachment?.url).toContain(`cid=${ATTACHMENT_CID}`);
		expect(attachment?.url).toContain(`space=${encodeURIComponent(SPACE)}`);
	});

	it.each([
		["a nested link", { $link: { $link: ATTACHMENT_CID } }],
		["an ipld link", { $link: { "/": ATTACHMENT_CID } }],
		["a bare ipld link", { "/": ATTACHMENT_CID }],
	])("builds a blob url from a ref stored as %s", async (_, ref) => {
		const rkey = nextTid();

		await putMessage(rkey, {
			attachments: [
				{
					name: "shot.png",
					blob: { $type: "blob", ref, mimeType: "image/png", size: 1234 },
				},
			],
		});

		const { messages } = await views.messages(SPACE, null, { limit: 1 });
		const [attachment] = messages[0]?.attachments ?? [];

		expect(attachment?.url).toContain(`cid=${ATTACHMENT_CID}`);
		expect(attachment?.url).not.toContain("object");
	});

	it("adds a timeline preview to images and none to other files", async () => {
		const rkey = nextTid();

		await putMessage(rkey, {
			attachments: [
				{
					name: "shot.png",
					blob: { $type: "blob", ref: { $link: ATTACHMENT_CID }, mimeType: "image/png", size: 1 },
				},
				{
					name: "notes.pdf",
					blob: {
						$type: "blob",
						ref: { $link: ATTACHMENT_CID },
						mimeType: "application/pdf",
						size: 1,
					},
				},
			],
		});

		const { messages } = await views.messages(SPACE, null, { limit: 1 });
		const [image, file] = messages[0]?.attachments ?? [];
		const preview = new URL(String(image?.previewUrl));

		expect(preview.searchParams.get("variant")).toBe("timeline");
		expect(preview.searchParams.get("cid")).toBe(ATTACHMENT_CID);
		expect(preview.searchParams.get("space")).toBe(SPACE);
		expect(new URL(String(image?.url)).searchParams.has("variant")).toBe(false);
		expect(file?.previewUrl).toBeUndefined();
	});

	it("signs the preview for the viewer the same way as the original", async () => {
		const key = "11".repeat(32);

		(ctx.config as unknown as Record<string, unknown>).SIGNING_KEY = key;

		const rkey = nextTid();

		await putMessage(rkey, {
			attachments: [
				{
					name: "shot.png",
					blob: { $type: "blob", ref: { $link: ATTACHMENT_CID }, mimeType: "image/png", size: 1 },
				},
			],
		});

		const { messages } = await views.messages(SPACE, null, { limit: 1 });

		const signed = views.forViewer(
			messages[0] as social.colibri.beta.channel.defs.MessageView,
			VIEWER,
		);

		const [attachment] = signed.attachments;
		const preview = new URL(String(attachment?.previewUrl));

		const grant = (viewer: string) => {
			return {
				did: String(preview.searchParams.get("did")),
				cid: ATTACHMENT_CID,
				space: SPACE,
				viewer,
			};
		};

		const now = Math.floor(Date.now() / 1000);
		const expiresAt = Number(preview.searchParams.get("exp"));
		const signature = String(preview.searchParams.get("sig"));

		expect(preview.searchParams.get("viewer")).toBe(VIEWER);
		expect(preview.searchParams.get("variant")).toBe("timeline");
		expect(verifyMediaGrant(key, grant(VIEWER), expiresAt, signature, now)).toBe(true);

		expect(verifyMediaGrant(key, grant("did:plc:someoneelse"), expiresAt, signature, now)).toBe(
			false,
		);
	});

	it("passes the spoiler flag through and omits it when unset", async () => {
		const rkey = nextTid();

		const blob = {
			$type: "blob",
			ref: { $link: ATTACHMENT_CID },
			mimeType: "image/png",
			size: 1234,
		};

		await putMessage(rkey, {
			attachments: [
				{ name: "hidden.png", blob, spoiler: true },
				{ name: "plain.png", blob },
				{ name: "off.png", blob, spoiler: false },
			],
		});

		const { messages } = await views.messages(SPACE, null, { limit: 1 });
		const [hidden, plain, off] = messages[0]?.attachments ?? [];

		expect(hidden?.spoiler).toBe(true);
		expect(plain).not.toHaveProperty("spoiler");
		expect(off).not.toHaveProperty("spoiler");
	});

	it("passes dimensions through only when both are positive integers", async () => {
		const rkey = nextTid();

		const blob = {
			$type: "blob",
			ref: { $link: ATTACHMENT_CID },
			mimeType: "image/png",
			size: 1234,
		};

		await putMessage(rkey, {
			attachments: [
				{ name: "sized.png", blob, width: 160, height: 120 },
				{ name: "half.png", blob, width: 160 },
				{ name: "bad.png", blob, width: 0, height: 1.5 },
			],
		});

		const { messages } = await views.messages(SPACE, null, { limit: 1 });
		const [sized, half, bad] = messages[0]?.attachments ?? [];

		expect(sized).toMatchObject({ width: 160, height: 120 });
		expect(half).not.toHaveProperty("width");
		expect(bad).not.toHaveProperty("width");
		expect(bad).not.toHaveProperty("height");
	});

	it("passes alt text through and omits it when empty", async () => {
		const rkey = nextTid();

		const blob = {
			$type: "blob",
			ref: { $link: ATTACHMENT_CID },
			mimeType: "image/png",
			size: 1234,
		};

		await putMessage(rkey, {
			attachments: [
				{ name: "bird.png", blob, alt: "A colibri hovering at a flower" },
				{ name: "plain.png", blob },
				{ name: "empty.png", blob, alt: "" },
			],
		});

		const { messages } = await views.messages(SPACE, null, { limit: 1 });
		const [described, plain, empty] = messages[0]?.attachments ?? [];

		expect(described?.alt).toBe("A colibri hovering at a flower");
		expect(plain).not.toHaveProperty("alt");
		expect(empty).not.toHaveProperty("alt");
	});

	it("points a moved message's attachment at the space it is being read in", async () => {
		const rkey = nextTid();

		await putMessage(rkey, {
			attachments: [
				{
					name: "shot.png",
					blob: {
						$type: "blob",
						ref: { $link: ATTACHMENT_CID },
						mimeType: "image/png",
						size: 1234,
					},
				},
			],
		});

		await putThread();
		await putMovedLabel(rkey, THREAD, nextTid());

		const { messages } = await views.messages(THREAD, null, { limit: 1 });
		const [attachment] = messages[0]?.attachments ?? [];

		expect(messages[0]?.channel).toBe(SPACE);
		expect(attachment?.url).toContain(`space=${encodeURIComponent(THREAD)}`);
	});
});
