import { social } from "@colibri-social/lexicons";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveArtwork } from "./activity-artwork.js";
import { resolveGame } from "./activity-game.js";
import {
	mapAtradioStatus,
	mapColibriActivity,
	mapGamesStatus,
	mapRockskyStatus,
	mapTealStatus,
} from "./activity-mapper.js";
import type { AppContext } from "./context.js";

// the lookups go online, so the mappers get a fixed answer instead
vi.mock("./activity-artwork.js", () => ({ resolveArtwork: vi.fn() }));
vi.mock("./activity-game.js", () => ({ resolveGame: vi.fn() }));

const ctx = {} as AppContext;

const NOW = Date.parse("2026-08-25T13:20:00.000Z");

const PLAY = {
	trackName: "Sick Like You",
	artists: [{ artistName: "Jaira Burns", artistMbId: "mbid:a6bf06a6-756f-4639-b8c0-0960a8d6cc0a" }],
	releaseName: "Hard To Love",
	releaseMbId: "mbid:fcdb5202-27a2-4500-90c6-5264a2cd2756",
	originUri: "https://www.last.fm/music/Jaira+Burns/_/Sick+Like+You",
	playedTime: "2026-08-25T13:18:51Z",
	duration: 140,
} as const;

const TRACK = {
	name: "The Diary of Jane (Single Version)",
	artist: "Breaking Benjamin",
	album: "Phobia (Explicit Version)",
	albumCoverUrl: "https://i.scdn.co/image/ab67616d0000b273742e415e7f4bc3ee0c8ad600",
	durationMs: 200597,
	source: "Rocksky (Desktop)",
	trackNumber: 2,
} as const;

const STATION = {
	stationId: "rb:960594a6-0601-11e8-ae97-52543be04c81",
	name: "Rock Antenne",
	streamUrl: "http://mp3channels.webradio.rockantenne.de/rockantenne",
	source: "radio-browser",
	genre: "rock",
	homepage: "http://www.rockantenne.de/",
	logo: "http://www.rockantenne.de/logos/rock-antenne/apple-touch-icon.png",
	country: "Germany",
	language: "german",
	bitrate: 128,
	codec: "MP3",
	tags: ["rock"],
} as const;

const status = (item: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
	return {
		$type: "fm.teal.actor.status",
		item,
		time: "2026-08-25T13:19:00Z",
		...extra,
	};
};

const rockskyStatus = (extra: Record<string, unknown> = {}) => {
	return {
		$type: "app.rocksky.actor.status",
		track: TRACK,
		startedAt: "2026-08-25T13:18:51.000Z",
		...extra,
	};
};

const atradioStatus = (
	station: Record<string, unknown> = STATION,
	playedAt = "2026-08-25T13:15:00.000Z",
) => {
	return { $type: "fm.atradio.actor.status", station, playedAt };
};

const GAME_URI =
	"at://did:web:gamesgamesgamesgames.games/games.gamesgamesgamesgames.game/3mgiamqx3l62d";

const gamesStatus = (extra: Record<string, unknown> = {}) => {
	return {
		$type: "games.atmosphere.status",
		game: GAME_URI,
		state: "Ranked Match",
		details: { event: "Turn 14 of 20" },
		embed: {
			external: { uri: "https://cartridge.dev/game/wuthering-waves", title: "Status Title" },
		},
		createdAt: "2026-08-25T13:10:00.000Z",
		staleAt: "2026-08-25T13:30:00.000Z",
		...extra,
	};
};

const genericPresenceActivity = (extra: Record<string, unknown> = {}) => {
	return {
		$type: "social.colibri.beta.presence.activity",
		title: "Hanging Out",
		summary: "on the Atmosphere",
		expiresAt: "2026-08-25T13:25:00.000Z",
		link: "https://example.org",
		progress: {
			startedAt: "2026-08-25T12:45:00.000Z",
		},
		...extra,
	};
};

const genericPlayingDetails = (extra: Record<string, unknown> = {}) => {
	return {
		$type: "social.colibri.beta.presence.activity#playing",
		platform: "steam",
		state: "Capture the Flag",
		event: "on ctf_2fort",
		...extra,
	};
};

const genericListeningDetails = (extra: Record<string, unknown> = {}) => {
	return {
		$type: "social.colibri.beta.presence.activity#listening",
		track: "The Holiday Spirit",
		album: "The Holiday Spirit",
		artists: ["Deadlock", "Valve"],
		...extra,
	};
};

const genericWatchingDetails = (extra: Record<string, unknown> = {}) => {
	return {
		$type: "social.colibri.beta.presence.activity#watching",
		...extra,
	};
};

const genericStreamingDetails = (extra: Record<string, unknown> = {}) => {
	return {
		$type: "social.colibri.beta.presence.activity#streaming",
		...extra,
	};
};

describe("ingesting activity records", () => {
	it.each([
		["listening", genericListeningDetails()],
		["watching", genericWatchingDetails()],
		["playing", genericPlayingDetails()],
		["streaming", genericStreamingDetails()],
	])("keeps a valid %s activity as it is", (_type, details) => {
		const record = genericPresenceActivity({ details });

		expect(mapColibriActivity(record, NOW)).toEqual(record);
	});

	it("ignores expired activities", () => {
		expect(
			mapColibriActivity(
				genericPresenceActivity({
					details: genericListeningDetails(),
					expiresAt: "2026-08-25T13:15:00.000Z",
				}),
				NOW,
			),
		).toBeNull();
	});

	it("ignores activities that expire in the far future", () => {
		expect(
			mapColibriActivity(
				genericPresenceActivity({
					details: genericPlayingDetails(),
					expiresAt: "2026-08-25T15:00:00.000Z",
				}),
				NOW,
			),
		).toBeNull();
	});

	it("progress does not extend the expiry", () => {
		const draft = mapColibriActivity(
			genericPresenceActivity({
				details: genericListeningDetails(),
				progress: {
					startedAt: "2026-08-25T16:18:00.000Z",
					endsAt: "2026-08-25T16:20:00.000Z",
				},
			}),
			NOW,
		);

		expect(draft?.expiresAt).toBe("2026-08-25T13:25:00.000Z");
	});

	it("ignores invalid records", () => {
		expect(
			mapColibriActivity(
				genericPresenceActivity({
					details: genericListeningDetails(),
					title: undefined,
				}),
				NOW,
			),
		).toBeNull();
	});

	it("keeps an activity without details", () => {
		expect(mapColibriActivity(genericPresenceActivity(), NOW)).not.toBeNull();
	});

	it("drops links that are not http", () => {
		const activity = mapColibriActivity(
			genericPresenceActivity({
				link: "javascript:alert(1)",
				service: { name: "Example", link: "javascript:alert(1)" },
			}),
			NOW,
		);

		expect(activity).not.toBeNull();
		expect(activity?.link).toBeUndefined();
		expect(activity?.service?.link).toBeUndefined();
	});
});

describe("mapRockskyStatus", () => {
	it("reads a track into a valid activity", () => {
		const activity = mapRockskyStatus(rockskyStatus(), NOW);

		expect(social.colibri.beta.presence.activity.$safeParse(activity).success).toBe(true);
		expect(activity?.title).toBe("The Diary of Jane (Single Version)");
		expect(activity?.summary).toBe("Phobia (Explicit Version) by Breaking Benjamin");
	});

	it("expired status is not ingested", () => {
		const activity = mapRockskyStatus(
			rockskyStatus({ expiresAt: "2026-08-25T13:00:00.000Z" }),
			NOW,
		);

		expect(activity).toBeNull();
	});

	it("invalid status is not ingested", () => {
		const activity = mapRockskyStatus(rockskyStatus({ track: { ...TRACK, name: undefined } }), NOW);

		expect(activity).toBeNull();
	});

	it("invalid album cover is not ingested", () => {
		const activity = mapRockskyStatus(
			rockskyStatus({ track: { ...TRACK, albumCoverUrl: "not a url" } }),
			NOW,
		);

		expect(activity).not.toBeNull();
		expect(activity?.imageUri).toBeUndefined();
	});

	it("prefers the expiry the record names over the track length", () => {
		const activity = mapRockskyStatus(
			rockskyStatus({ expiresAt: "2026-08-25T13:25:00.000Z" }),
			NOW,
		);

		expect(activity?.expiresAt).toBe("2026-08-25T13:25:00.000Z");
	});

	it("falls back to ten minutes without an expiry or a length", () => {
		const track = { ...TRACK, durationMs: undefined };

		expect(mapRockskyStatus(rockskyStatus({ track }), NOW)?.expiresAt).toBe(
			"2026-08-25T13:28:51.000Z",
		);
	});
});

describe("mapAtradioStatus", () => {
	it("reads a station into a valid activity", () => {
		const activity = mapAtradioStatus(atradioStatus(), NOW);

		expect(social.colibri.beta.presence.activity.$safeParse(activity).success).toBe(true);
		expect(activity?.title).toBe("Rock Antenne");
		expect(activity?.summary).toBe("rock");
		expect(activity?.link).toBe("http://www.rockantenne.de/");
	});

	it("keeps a station for six hours", () => {
		expect(mapAtradioStatus(atradioStatus(), NOW)?.expiresAt).toBe("2026-08-25T19:15:00.000Z");
		expect(mapAtradioStatus(atradioStatus(STATION, "2026-08-25T06:20:00.000Z"), NOW)).toBeNull();
	});

	it("uses the description when a station has no genre", () => {
		const station = { ...STATION, genre: undefined, description: "The best rock" };

		expect(mapAtradioStatus(atradioStatus(station), NOW)?.summary).toBe("The best rock");
	});

	it("ignores a station without a name", () => {
		expect(mapAtradioStatus(atradioStatus({ ...STATION, name: undefined }), NOW)).toBeNull();
	});

	it("drops a homepage that is not http", () => {
		const station = { ...STATION, homepage: "javascript:alert(1)" };
		const activity = mapAtradioStatus(atradioStatus(station), NOW);

		expect(activity).not.toBeNull();
		expect(activity?.link).toBeUndefined();
	});
});

describe("mapTealStatus", () => {
	beforeEach(() => {
		vi.mocked(resolveArtwork).mockReset().mockResolvedValue("https://covers.test/album.jpg");
	});

	it("reads a play into a valid activity", async () => {
		const activity = await mapTealStatus(status(PLAY), NOW, ctx);

		expect(social.colibri.beta.presence.activity.$safeParse(activity).success).toBe(true);
		expect(activity?.title).toBe("Sick Like You");
		expect(activity?.summary).toBe("Hard To Love by Jaira Burns");
		expect(activity?.imageUri).toBe("https://covers.test/album.jpg");
	});

	it("reads the duration as seconds", async () => {
		const activity = await mapTealStatus(status(PLAY), NOW, ctx);

		expect(activity?.progress?.startedAt).toBe("2026-08-25T13:18:51.000Z");
		expect(activity?.progress?.endsAt).toBe("2026-08-25T13:21:11.000Z");
		expect(activity?.expiresAt).toBe("2026-08-25T13:21:11.000Z");
	});

	it("reads the epoch seconds the alpha collection writes", async () => {
		const epoch = (iso: string) => {
			return String(Date.parse(iso) / 1000);
		};

		const activity = await mapTealStatus(
			{
				time: epoch("2026-08-25T13:19:00Z"),
				expiry: epoch("2026-08-25T13:29:00Z"),
				item: { trackName: "Sick Like You" },
			},
			NOW,
			ctx,
		);

		expect(activity?.progress?.startedAt).toBe("2026-08-25T13:19:00.000Z");
		expect(activity?.expiresAt).toBe("2026-08-25T13:29:00.000Z");
	});

	it("keeps no more artists than the lexicon allows", async () => {
		const artists = Array.from({ length: 20 }, (_, index) => ({ artistName: `Artist ${index}` }));
		const activity = await mapTealStatus(status({ ...PLAY, artists }), NOW, ctx);

		expect(activity?.details).toMatchObject({ artists: { length: 16 } });
		expect(social.colibri.beta.presence.activity.$safeParse(activity).success).toBe(true);
	});

	it("keeps the song when no cover is found", async () => {
		vi.mocked(resolveArtwork).mockResolvedValue(undefined);

		const activity = await mapTealStatus(status(PLAY), NOW, ctx);

		expect(activity).not.toBeNull();
		expect(activity?.imageUri).toBeUndefined();
	});

	it("looks up no cover for a song that is over or stopped", async () => {
		const over = status(PLAY, { expiry: "2026-08-25T13:00:00.000Z" });
		const stopped = status({ trackName: "", artists: [] });

		expect(await mapTealStatus(over, NOW, ctx)).toBeNull();
		expect(await mapTealStatus(stopped, NOW, ctx)).toBeNull();
		expect(resolveArtwork).not.toHaveBeenCalled();
	});

	it("prefers the expiry the record names over the track length", async () => {
		const record = status(PLAY, { expiry: "2026-08-25T13:25:00.000Z" });

		expect((await mapTealStatus(record, NOW, ctx))?.expiresAt).toBe("2026-08-25T13:25:00.000Z");
	});

	it("falls back to ten minutes without an expiry or a length", async () => {
		const record = status({ ...PLAY, duration: undefined });

		expect((await mapTealStatus(record, NOW, ctx))?.expiresAt).toBe("2026-08-25T13:29:00.000Z");
	});

	it("drops a link that is not http", async () => {
		const record = status({ ...PLAY, originUri: "javascript:alert(1)" });
		const activity = await mapTealStatus(record, NOW, ctx);

		expect(activity).not.toBeNull();
		expect(activity?.link).toBeUndefined();
	});
});

describe("mapGamesStatus", () => {
	beforeEach(() => {
		vi.mocked(resolveGame).mockReset().mockResolvedValue({ title: null, imageUrl: null });
	});

	it("reads a status into a valid activity", async () => {
		const activity = await mapGamesStatus(gamesStatus(), NOW, ctx);

		expect(social.colibri.beta.presence.activity.$safeParse(activity).success).toBe(true);
		expect(activity?.title).toBe("Status Title");
		expect(activity?.summary).toBe("Ranked Match - Turn 14 of 20");
		expect(activity?.expiresAt).toBe("2026-08-25T13:30:00.000Z");
		expect(activity?.details).toMatchObject({ game: GAME_URI, state: "Ranked Match" });
	});

	it("prefers the name and cover from the game record", async () => {
		vi.mocked(resolveGame).mockResolvedValue({
			title: "Wuthering Waves",
			imageUrl: "https://pds.test/cover.png",
		});

		const activity = await mapGamesStatus(gamesStatus(), NOW, ctx);

		expect(activity?.title).toBe("Wuthering Waves");
		expect(activity?.imageUri).toBe("https://pds.test/cover.png");
	});

	it("ignores a status when neither it nor the game record has a title", async () => {
		expect(await mapGamesStatus(gamesStatus({ embed: {} }), NOW, ctx)).toBeNull();
	});

	it.each(["https://example.com/game", "at://not valid"])(
		"keeps the status when its game link is %s",
		async (game) => {
			const activity = await mapGamesStatus(gamesStatus({ game }), NOW, ctx);

			expect(activity?.title).toBe("Status Title");
			expect(activity?.details).toMatchObject({ game: undefined });
		},
	);

	it("looks up no game for a stale status", async () => {
		const stale = gamesStatus({ staleAt: "2026-08-25T13:00:00.000Z" });

		expect(await mapGamesStatus(stale, NOW, ctx)).toBeNull();
		expect(resolveGame).not.toHaveBeenCalled();
	});

	it("falls back to ten minutes without a staleAt", async () => {
		const record = gamesStatus({ createdAt: "2026-08-25T13:15:00.000Z", staleAt: undefined });

		expect((await mapGamesStatus(record, NOW, ctx))?.expiresAt).toBe("2026-08-25T13:25:00.000Z");
	});
});
