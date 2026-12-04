import { ChannelType, type Client, Collection } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { DiscordConnector } from "./connector.js";

const room = { remoteSpace: "guild", remoteRoom: "voice" };
const voice = { id: room.remoteRoom, type: ChannelType.GuildVoice, name: "Lounge", rawPosition: 0 };
const until = "2026-01-02T00:00:00.000Z";

function connectorFor(...channels: { id: string }[]) {
	const cache = new Map(channels.map((channel) => [channel.id, channel]));

	const client = {
		user: { id: "bot" },
		channels: { fetch: async (id: string) => cache.get(id) },
		guilds: { cache: new Map([[room.remoteSpace, { channels: { cache } }]]) },
	};

	return new DiscordConnector({ client: client as unknown as Client, token: "unused" });
}

describe("Discord voice channel chat", () => {
	it("discovers voice rooms as voice without including stage channels", async () => {
		const stage = { ...voice, id: "stage", type: ChannelType.GuildStageVoice };
		const text = { id: "text", type: ChannelType.GuildText, name: "general", rawPosition: 1 };
		const connector = connectorFor(text, voice, stage);

		await expect(connector.listRooms(room.remoteSpace)).resolves.toEqual([
			{ id: voice.id, name: voice.name, kind: "voice" },
			{ id: text.id, name: text.name, kind: "text" },
		]);
	});

	it("sends ordinary messages through the voice room's webhook", async () => {
		const send = vi.fn().mockResolvedValue({ id: "123" });
		const webhook = { id: "hook", owner: { id: "bot" }, name: "Colibri", send };

		const channel = {
			...voice,
			fetchWebhooks: async () => new Collection([[webhook.id, webhook]]),
		};

		const connector = connectorFor(channel);

		await expect(
			connector.sendMessage({
				...room,
				author: { did: "did:plc:ada", name: "Ada" },
				markdown: "Hello from Colibri!",
				attachments: [],
				embeds: [],
			}),
		).resolves.toBe("123");

		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({ content: "Hello from Colibri!", username: "Ada" }),
		);
	});

	it("backfills room messages even though a voice channel has no thread manager", async () => {
		const createdAt = new Date("2026-01-01T00:00:00.000Z");

		const message = {
			id: "456",
			guildId: room.remoteSpace,
			author: {
				id: "ada",
				displayName: "Ada",
				displayAvatarURL: () => "https://example.org/a.png",
			},
			content: "Hello from Discord!",
			embeds: [],
			attachments: new Collection(),
			createdAt,
		};

		const channel = {
			...voice,
			createdAt,
			messages: { fetch: async () => new Collection([[message.id, message]]) },
		};

		const connector = connectorFor(channel);

		await expect(connector.roomCreatedAt(room)).resolves.toBe(createdAt.toISOString());
		await expect(connector.listThreads({ ...room, until })).resolves.toEqual([]);

		await expect(connector.fetchHistory({ ...room, until })).resolves.toMatchObject([
			{ ...room, id: message.id, markdown: message.content },
		]);
	});

	it("imports animated avatars as static images", async () => {
		const createdAt = new Date("2026-01-01T00:00:00.000Z");

		const displayAvatarURL = (options: { forceStatic?: boolean }) => {
			return options.forceStatic
				? "https://cdn.discordapp.com/avatars/ada/a_hash.png"
				: "https://cdn.discordapp.com/avatars/ada/a_hash.gif";
		};

		const message = {
			id: "456",
			guildId: room.remoteSpace,
			author: { id: "ada", displayName: "Ada", displayAvatarURL },
			content: "Hello from Discord!",
			embeds: [],
			attachments: new Collection(),
			createdAt,
		};

		const channel = {
			...voice,
			createdAt,
			messages: { fetch: async () => new Collection([[message.id, message]]) },
		};

		const connector = connectorFor(channel);

		await expect(connector.fetchHistory({ ...room, until })).resolves.toMatchObject([
			{
				author: {
					avatarUrl: "https://cdn.discordapp.com/avatars/ada/a_hash.png",
				},
			},
		]);
	});

	it.each([undefined, "456"])(
		"rejects thread creation (anchor: %s) before fetching an anchor",
		async (anchor) => {
			const fetch = vi.fn();
			const channel = { ...voice, messages: { fetch } };
			const connector = connectorFor(channel);

			await expect(connector.createThread({ ...room, name: "Topic", anchor })).rejects.toThrow(
				/thread/i,
			);

			expect(fetch).not.toHaveBeenCalled();
		},
	);
});
