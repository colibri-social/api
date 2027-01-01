import {
	ChannelType,
	type Client,
	Collection,
	DiscordAPIError,
	GuildPremiumTier,
	RESTJSONErrorCodes,
} from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { DiscordConnector } from "./connector.js";
import { MAX_DISCORD_CONTENT } from "./markdown.js";
import { contentWithNote, oversizedNote, splitAttachments } from "./oversized.js";

const MEBIBYTE = 1024 * 1024;

const clip = {
	url: "https://api.example.com/blob?cid=abc&sig=def",
	name: "my_clip.mp4",
	mimeType: "video/mp4",
	size: 24 * MEBIBYTE,
};

const photo = { ...clip, name: "cat.png", mimeType: "image/png", size: MEBIBYTE };

const message = {
	remoteSpace: "guild",
	remoteRoom: "room",
	author: { did: "did:plc:ada", name: "Ada" },
	markdown: "Look at this",
	attachments: [photo, clip],
	embeds: [],
};

const setup = () => {
	const send = vi.fn().mockResolvedValue({ id: "123" });
	const editMessage = vi.fn().mockResolvedValue({});
	const webhook = { id: "hook", owner: { id: "bot" }, name: "Colibri", send, editMessage };

	const channel = {
		id: "room",
		type: ChannelType.GuildText,
		guild: { premiumTier: GuildPremiumTier.None },
		fetchWebhooks: async () => new Collection([[webhook.id, webhook]]),
	};

	const client = {
		user: { id: "bot" },
		channels: { fetch: async () => channel },
		guilds: { cache: new Map() },
	};

	const connector = new DiscordConnector({
		client: client as unknown as Client,
		token: "unused",
	});

	return { connector, send, editMessage };
};

describe("splitAttachments", () => {
	it("follows the upload limit of the server's boost tier", () => {
		expect(splitAttachments([photo, clip], GuildPremiumTier.Tier1)).toEqual({
			files: [photo],
			oversized: [clip],
		});

		expect(splitAttachments([photo, clip], GuildPremiumTier.Tier2).oversized).toEqual([]);
	});

	it("tries to upload a file of unknown size", () => {
		const unknown = { ...clip, size: undefined };

		expect(splitAttachments([unknown], GuildPremiumTier.None).files).toEqual([unknown]);
	});
});

describe("oversizedNote", () => {
	it("names the file with its size and links it", () => {
		expect(oversizedNote([clip])).toBe(
			`-# my\\_clip.mp4 (24.0 MB) is too large for Discord: [open file](<${clip.url}>)`,
		);
	});

	it("hides a spoiler", () => {
		expect(oversizedNote([{ ...clip, spoiler: true }])).toMatch(/^-# \|\|.*\|\|$/);
	});

	it("leaves the links out when they don't fit", () => {
		const long = { ...clip, url: `https://example.com/${"a".repeat(600)}` };
		const note = oversizedNote([long, long, long]);

		expect(note).not.toContain("https://");
		expect(note.split("\n")).toHaveLength(3);
	});
});

describe("contentWithNote", () => {
	it("shortens the message and keeps the note whole", () => {
		const note = oversizedNote([clip]);
		const content = contentWithNote("a".repeat(MAX_DISCORD_CONTENT), note);

		expect(content).toHaveLength(MAX_DISCORD_CONTENT);
		expect(content.endsWith(`...\n${note}`)).toBe(true);
	});
});

describe("sending oversized attachments", () => {
	it("uploads what fits, notes the rest and keeps the note on an edit", async () => {
		const { connector, send, editMessage } = setup();
		const note = oversizedNote([clip]);

		await connector.sendMessage(message);

		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				content: `Look at this\n${note}`,
				files: [expect.objectContaining({ name: "cat.png" })],
			}),
		);

		await connector.editMessage({ ...message, id: "123", markdown: "Edited" });

		expect(editMessage).toHaveBeenCalledWith(
			"123",
			expect.objectContaining({ content: `Edited\n${note}` }),
		);
	});

	it("sends the message without files when Discord still refuses the upload", async () => {
		const { connector, send } = setup();
		const code = RESTJSONErrorCodes.RequestEntityTooLarge;

		send.mockRejectedValueOnce(
			new DiscordAPIError(
				{ code, message: "Request entity too large" },
				code,
				413,
				"POST",
				"https://discord.com/api",
				{ files: undefined, body: undefined },
			),
		);

		await expect(connector.sendMessage({ ...message, attachments: [photo] })).resolves.toBe("123");

		expect(send).toHaveBeenLastCalledWith(
			expect.objectContaining({
				content: `Look at this\n${oversizedNote([photo])}`,
				files: [],
			}),
		);
	});
});
