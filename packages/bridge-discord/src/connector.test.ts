import {
	ChannelType,
	type Client,
	Collection,
	DiscordAPIError,
	PermissionFlagsBits,
	RESTJSONErrorCodes,
	SnowflakeUtil,
} from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { DiscordConnector } from "./connector.js";

const room = { remoteSpace: "guild", remoteRoom: "voice" };
const voice = { id: room.remoteRoom, type: ChannelType.GuildVoice, name: "Lounge", rawPosition: 0 };
const until = "2026-01-02T00:00:00.000Z";

function grants(...flags: bigint[]) {
	return () => ({ has: (flag: bigint) => flags.includes(flag) });
}

const everything = grants(PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory);

function connectorFor(...channels: { id: string; permissionsFor?: unknown }[]) {
	const cache = new Map<string, unknown>();
	const guild = { channels: { cache }, members: { me: { id: "bot" } }, memberCount: 1500 };

	for (const channel of channels) {
		cache.set(channel.id, { permissionsFor: everything, ...channel, guild });
	}

	const client = {
		user: { id: "bot" },
		channels: { fetch: async (id: string) => cache.get(id) },
		guilds: { cache: new Map([[room.remoteSpace, guild]]) },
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

	it("gives each name a webhook posts under its own author id", async () => {
		const createdAt = new Date("2026-01-01T00:00:00.000Z");

		const fromWebhook = (id: string, name: string) => {
			return {
				id,
				guildId: room.remoteSpace,
				webhookId: "hook",
				applicationId: null,
				author: {
					id: "hook",
					displayName: name,
					displayAvatarURL: () => `https://example.org/${name}.png`,
				},
				content: "hi",
				embeds: [],
				attachments: new Collection(),
				createdAt,
			};
		};

		const first = fromWebhook("1", "Ada");
		const second = fromWebhook("2", "Grace");

		const channel = {
			...voice,
			createdAt,
			messages: {
				fetch: async () => {
					return new Collection([
						[first.id, first],
						[second.id, second],
					]);
				},
			},
		};

		const connector = connectorFor(channel);

		await expect(connector.fetchHistory({ ...room, until })).resolves.toMatchObject([
			{ author: { id: "webhook:hook:Ada", name: "Ada" } },
			{ author: { id: "webhook:hook:Grace", name: "Grace" } },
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

describe("Discord room access", () => {
	const text = { id: "text", type: ChannelType.GuildText, name: "general", rawPosition: 0 };

	it("marks rooms the bot can't see or can't read the history of", async () => {
		const hidden = { ...text, id: "hidden", name: "staff", permissionsFor: grants() };

		const recent = {
			...text,
			id: "recent",
			name: "news",
			rawPosition: 1,
			permissionsFor: grants(PermissionFlagsBits.ViewChannel),
		};

		const connector = connectorFor(text, hidden, recent);

		await expect(connector.listRooms(room.remoteSpace)).resolves.toEqual([
			{ id: text.id, name: text.name, kind: "text" },
			{ id: hidden.id, name: hidden.name, kind: "text", access: "noAccess" },
			{ id: recent.id, name: recent.name, kind: "text", access: "noHistory" },
		]);
	});

	it("reports missing history access before an import starts", async () => {
		const connector = connectorFor({
			...text,
			permissionsFor: grants(PermissionFlagsBits.ViewChannel),
		});

		await expect(connector.historyAccess({ ...room, remoteRoom: text.id })).resolves.toBe(
			"noHistory",
		);
	});

	it("names the missing access behind an error Discord raised during an import", () => {
		const connector = connectorFor();

		const refusal = (code: RESTJSONErrorCodes) => {
			return new DiscordAPIError({ code, message: "refused" }, code, 403, "GET", "/channels", {});
		};

		expect(connector.accessFailure(refusal(RESTJSONErrorCodes.MissingAccess))).toBe("noAccess");

		expect(connector.accessFailure(refusal(RESTJSONErrorCodes.MissingPermissions))).toBe(
			"noHistory",
		);

		expect(connector.accessFailure(refusal(RESTJSONErrorCodes.UnknownMessage))).toBeUndefined();
	});

	it("treats a Missing Access error from Discord as no access", async () => {
		const connector = connectorFor();

		const refused = new DiscordAPIError(
			{ code: RESTJSONErrorCodes.MissingAccess, message: "Missing Access" },
			RESTJSONErrorCodes.MissingAccess,
			403,
			"GET",
			"/channels/text",
			{},
		);

		const client = (connector as unknown as { client: Client }).client;

		client.channels.fetch = (async () => {
			throw refused;
		}) as unknown as Client["channels"]["fetch"];

		await expect(connector.historyAccess({ ...room, remoteRoom: text.id })).resolves.toBe(
			"noAccess",
		);
	});
});

describe("Discord history size", () => {
	const DAY = 86_400_000;

	const history = (count: number) => {
		const newest = Date.parse(until) - 1000;

		const messages = Array.from({ length: count }, (_, index) => {
			const createdTimestamp = newest - index * DAY;

			return {
				id: SnowflakeUtil.generate({ timestamp: createdTimestamp }).toString(),
				guildId: room.remoteSpace,
				system: false,
				author: { id: "ada" },
				createdTimestamp,
			};
		});

		const fetch = vi.fn(async (options: { before: string; limit: number }) => {
			const page = messages
				.filter((message) => BigInt(message.id) < BigInt(options.before))
				.slice(0, options.limit);

			return new Collection(page.map((message) => [message.id, message]));
		});

		const channel = { ...voice, messages: { fetch } };

		return { fetch, connector: connectorFor(channel) };
	};

	it("returns the first message past the limit and stops reading", async () => {
		const { fetch, connector } = history(450);
		const horizon = new Date(Date.parse(until) - 1000 - 150 * DAY).toISOString();

		await expect(connector.historyHorizon({ ...room, until, limit: 150 })).resolves.toBe(horizon);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("looks only at messages after since", async () => {
		const { connector } = history(450);
		const since = new Date(Date.parse(until) - 30 * DAY).toISOString();

		await expect(connector.historyHorizon({ ...room, since, until, limit: 30 })).resolves.toBe(
			undefined,
		);

		await expect(connector.historyHorizon({ ...room, since, until, limit: 29 })).resolves.toBe(
			new Date(Date.parse(until) - 1000 - 29 * DAY).toISOString(),
		);
	});

	it("finds no horizon when the channel is smaller than the limit", async () => {
		const { connector } = history(250);

		await expect(connector.historyHorizon({ ...room, until, limit: 1000 })).resolves.toBe(
			undefined,
		);
	});

	it("reads the member count of the server", async () => {
		const { connector } = history(0);

		await expect(connector.remoteMemberCount(room.remoteSpace)).resolves.toBe(1500);
	});
});
