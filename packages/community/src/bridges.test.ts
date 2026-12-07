import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import {
	COLLECTIONS,
	channelSpace,
	communitySpaces,
	SELF,
	SPACE_TYPES,
	threadSpace,
} from "@colibri-social/lexicons";
import { applyChange, type ProjectionDeps } from "@colibri-social/projections";
import { XrpcError } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { admitCommunityWrites } from "./admission.js";
import { type BridgeFailure, type BridgeRegistration, Bridges } from "./bridges.js";
import type { CommunityCredentials } from "./credentials.js";
import { CommunityLoader } from "./loader.js";
import { CommunityWriter } from "./writes.js";

const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
const ADMIN = "did:plc:adminxxxxxxxxxxxxxxxxxxxxxxx";
const BRIDGE = "did:plc:bridgexxxxxxxxxxxxxxxxxxxxxx";
const OTHER_BRIDGE = "did:plc:otherbridgexxxxxxxxxxxxxxxx";
const SPACES = communitySpaces(COMMUNITY);
const GENERAL = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannel001");
const RANDOM = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannel002");
const VOICE = channelSpace(COMMUNITY, SPACE_TYPES.channelVoice, "3lkchannel003");
const MEMBER = "did:plc:memberxxxxxxxxxxxxxxxxxxxxxx";
const ALICE_DID = "did:plc:alicexxxxxxxxxxxxxxxxxxxxxxx";
const REMOTE = { platform: "chat", remoteSpace: "server-1", remoteSpaceName: "Server One" };
const ALICE = { id: "alice-1", name: "Alice" };
const BOB = { id: "bob-1", name: "Bob" };

let database: TestDatabase;
let bridges: Bridges;
let writer: CommunityWriter;
let clock: Date;
let missingBlobs: Set<string>;
let stored: Set<string>;
let pdsCalls: string[];

const missingAvatar = (record: Record<string, unknown>): string | undefined => {
	const bridged = record.bridged as { avatar?: { ref: { $link: string } } } | undefined;
	const avatar = bridged?.avatar?.ref.$link;

	return avatar && missingBlobs.has(avatar) ? avatar : undefined;
};

type FakeWrite = {
	$type: string;
	collection: string;
	rkey: string;
	value: Record<string, unknown>;
};

const fakeCredentials = (): CommunityCredentials => {
	const pds = {
		putRecord: async (
			_session: unknown,
			write: { collection: string; rkey: string; record: Record<string, unknown> },
		) => {
			pdsCalls.push("putRecord");

			const avatar = missingAvatar(write.record);

			if (avatar) {
				throw new XrpcError(
					400,
					"InvalidRequest",
					`Could not find blob: ${avatar}`,
					"com.atproto.space.putRecord",
				);
			}

			stored.add(`${write.collection} ${write.rkey}`);

			return {
				uri: `at://${COMMUNITY}/${write.collection}/${write.rkey}`,
				cid: `bafy${write.rkey}`,
			};
		},
		applyWrites: async (_session: unknown, params: { writes: FakeWrite[] }) => {
			pdsCalls.push("applyWrites");

			for (const write of params.writes) {
				const avatar = missingAvatar(write.value);
				const key = `${write.collection} ${write.rkey}`;
				const creates = write.$type === "com.atproto.space.applyWrites#create";

				if (avatar || (creates && stored.has(key))) {
					throw new XrpcError(
						400,
						"InvalidRequest",
						avatar ? `Could not find blob: ${avatar}` : `Record already exists: ${key}`,
						"com.atproto.space.applyWrites",
					);
				}
			}

			for (const write of params.writes) stored.add(`${write.collection} ${write.rkey}`);

			return params.writes.map((write) => ({
				$type: write.$type.replace(/#(create|update)$/, "#$1Result"),
				uri: `at://${COMMUNITY}/${write.collection}/${write.rkey}`,
				cid: `bafy${write.rkey}`,
			}));
		},
		deleteRecord: async () => undefined,
		uploadBlob: async (_session: unknown, bytes: Uint8Array, mimeType: string) => ({
			blob: { $type: "blob", ref: { $link: "bafyblob" }, mimeType, size: bytes.byteLength },
		}),
	};

	return { connect: async () => ({ pds, session: {} }) } as unknown as CommunityCredentials;
};

const expectFailure = async (work: Promise<unknown>, failure: BridgeFailure) => {
	await expect(work).rejects.toMatchObject({ name: "BridgeError", failure });
};

type Limit = { capacity: number; refillPerSecond: number };

const createBridges = (rateLimit?: Limit, importRateLimit?: Limit, blobRateLimit?: Limit) => {
	return new Bridges({
		db: database.db,
		tables: database.tables,
		loader: new CommunityLoader({ db: database.db, tables: database.tables }),
		writer,
		now: () => clock,
		...(rateLimit ? { rateLimit } : {}),
		...(importRateLimit ? { importRateLimit } : {}),
		...(blobRateLimit ? { blobRateLimit } : {}),
	});
};

const paired = async (): Promise<BridgeRegistration> => {
	const { code } = await bridges.createPairing(BRIDGE, REMOTE);

	return bridges.redeemPairing(COMMUNITY, ADMIN, code);
};

const linked = async (): Promise<BridgeRegistration> => {
	const registration = await paired();

	return bridges.update(
		{ community: COMMUNITY, registration: registration.id },
		{ links: [{ channel: GENERAL, remoteRoom: "room-1", remoteName: "general" }] },
	);
};

const keyOf = (registration: BridgeRegistration) => {
	return {
		community: COMMUNITY,
		registration: registration.id,
	};
};

const deleteChannel = async (space: string) => {
	await database.db
		.delete(database.tables.channels)
		.where(eq(database.tables.channels.space, space));
};

const messages = () => {
	return database.db.select().from(database.tables.messages);
};

const reactions = () => {
	return database.db.select().from(database.tables.reactions);
};

beforeEach(async () => {
	database = await openTestDatabase();
	clock = new Date("2026-09-24T12:00:00.000Z");
	missingBlobs = new Set();
	stored = new Set();
	pdsCalls = [];
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(clock);

	const projections: ProjectionDeps = {
		db: database.db,
		tables: database.tables,
		now: () => clock.toISOString(),
		admit: admitCommunityWrites(database.tables),
	};

	writer = new CommunityWriter({
		credentials: fakeCredentials(),
		mirror: { db: database.db, tables: database.tables, projections },
	});

	bridges = createBridges();

	await database.db.insert(database.tables.communities).values({
		did: COMMUNITY,
		handle: null,
		name: "Bridged",
		description: null,
		managingApp: null,
		pictureCid: null,
		bannerCid: null,
		labelers: [],
		migratedFrom: null,
		profileSpace: SPACES.profile,
		configSpace: SPACES.configuration,
		membersSpace: SPACES.members,
		moderationSpace: SPACES.moderation,
		indexedAt: clock.toISOString(),
	});

	for (const [space, name] of [
		[GENERAL, "general"],
		[RANDOM, "random"],
		[VOICE, "voice"],
	] as const) {
		await applyChange(
			{ db: database.db, tables: database.tables, now: () => clock.toISOString() },
			{
				space,
				author: COMMUNITY,
				puts: [
					{
						collection: "social.colibri.beta.channel",
						rkey: SELF,
						cid: `bafychannel${name}`,
						value: { $type: "social.colibri.beta.channel", name },
					},
				],
				deletes: [],
			},
		);
	}
});

afterEach(async () => {
	vi.useRealTimers();
	await database.destroy();
});

describe("pairing", () => {
	it("registers a bridge with no links when an admin redeems its code", async () => {
		const registration = await paired();

		expect(registration).toMatchObject({
			community: COMMUNITY,
			bridge: BRIDGE,
			platform: "chat",
			remoteSpace: "server-1",
			remoteSpaceName: "Server One",
			links: [],
			enabled: true,
			createdBy: ADMIN,
		});

		expect(await bridges.registrationsHeldBy(BRIDGE)).toHaveLength(1);
	});

	it("accepts a code typed in lower case with separators", async () => {
		const { code } = await bridges.createPairing(BRIDGE, REMOTE);
		const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4).toLowerCase()}`;

		await expect(bridges.redeemPairing(COMMUNITY, ADMIN, typed)).resolves.toMatchObject({
			bridge: BRIDGE,
		});
	});

	it("refuses a code that was already used", async () => {
		const { code } = await bridges.createPairing(BRIDGE, REMOTE);

		await bridges.redeemPairing(COMMUNITY, ADMIN, code);

		await expectFailure(bridges.redeemPairing(COMMUNITY, ADMIN, code), "pairingNotFound");
	});

	it("refuses an expired code", async () => {
		const { code } = await bridges.createPairing(BRIDGE, REMOTE);

		clock = new Date(clock.getTime() + 11 * 60 * 1000);

		await expectFailure(bridges.pairing(code), "pairingNotFound");
	});

	it("refuses to connect the same remote space twice", async () => {
		await paired();

		const { code } = await bridges.createPairing(BRIDGE, REMOTE);

		await expectFailure(bridges.redeemPairing(COMMUNITY, ADMIN, code), "alreadyRegistered");
	});

	it("caps how many codes a bridge can hold open", async () => {
		for (let i = 0; i < 10; i++) await bridges.createPairing(BRIDGE, REMOTE);

		await expectFailure(bridges.createPairing(BRIDGE, REMOTE), "rateLimited");
	});
});

describe("links", () => {
	it("links a community voice channel to a remote room", async () => {
		const registration = await paired();
		const links = [{ channel: VOICE, remoteRoom: "room-3", remoteName: "voice" }];

		const updated = await bridges.update(keyOf(registration), { links });

		expect(updated.links).toEqual(links);
	});

	it("refuses a link to a channel the community does not have", async () => {
		const registration = await paired();
		const missing = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkmissing001");

		await expectFailure(
			bridges.update(keyOf(registration), {
				links: [{ channel: missing, remoteRoom: "room-9", remoteName: "gone" }],
			}),
			"channelNotFound",
		);
	});

	it("drops a link to a deleted channel when an admin saves other changes", async () => {
		const registration = await paired();
		const stale = { channel: RANDOM, remoteRoom: "room-2", remoteName: "random" };
		const fresh = { channel: GENERAL, remoteRoom: "room-1", remoteName: "general" };

		await bridges.update(keyOf(registration), { links: [stale], channels: [RANDOM] });
		await deleteChannel(RANDOM);

		const updated = await bridges.update(keyOf(registration), {
			links: [stale, fresh],
			channels: [RANDOM],
		});

		expect(updated.links).toEqual([fresh]);
		expect(updated.channels).toEqual([]);
	});

	it("drops links to deleted channels when an admin pauses the registration", async () => {
		const registration = await paired();
		const stale = { channel: RANDOM, remoteRoom: "room-2", remoteName: "random" };

		await bridges.update(keyOf(registration), { links: [stale] });
		await deleteChannel(RANDOM);

		const updated = await bridges.update(keyOf(registration), { enabled: false });

		expect(updated.links).toEqual([]);
		expect(updated.enabled).toBe(false);
	});

	it("replaces the remote room list a bridge reports", async () => {
		const registration = await paired();

		await bridges.putRemoteRooms(BRIDGE, keyOf(registration), [
			{ id: "room-1", name: "general" },
			{ id: "room-2", name: "random", kind: "text", parent: "Chat" },
		]);

		await bridges.putRemoteRooms(BRIDGE, keyOf(registration), [{ id: "room-2", name: "random" }]);

		const rooms = await bridges.remoteRooms(keyOf(registration));

		expect(rooms.map((room) => room.remoteRoom)).toEqual(["room-2"]);
	});

	it("updates a remote room the bridge reports again", async () => {
		const registration = await paired();

		await bridges.putRemoteRooms(BRIDGE, keyOf(registration), [
			{ id: "room-1", name: "general" },
			{ id: "room-2", name: "random" },
		]);

		await bridges.putRemoteRooms(BRIDGE, keyOf(registration), [
			{ id: "room-2", name: "off-topic", kind: "text" },
			{ id: "room-1", name: "general" },
		]);

		const rooms = await bridges.remoteRooms(keyOf(registration));

		expect(rooms).toMatchObject([
			{ remoteRoom: "room-2", name: "off-topic", kind: "text", position: 0 },
			{ remoteRoom: "room-1", name: "general", position: 1 },
		]);
	});

	it("keeps which remote rooms the bridge lacks permissions in", async () => {
		const registration = await paired();

		await bridges.putRemoteRooms(BRIDGE, keyOf(registration), [
			{ id: "room-1", name: "general", access: "noAccess" },
		]);

		await bridges.putRemoteRooms(BRIDGE, keyOf(registration), [
			{ id: "room-1", name: "general" },
			{ id: "room-2", name: "news", access: "noHistory" },
		]);

		expect(await bridges.remoteRooms(keyOf(registration))).toMatchObject([
			{ remoteRoom: "room-1", access: null },
			{ remoteRoom: "room-2", access: "noHistory" },
		]);
	});

	it("clears the remote rooms when a bridge reports none", async () => {
		const registration = await paired();

		await bridges.putRemoteRooms(BRIDGE, keyOf(registration), [{ id: "room-1", name: "general" }]);
		await bridges.putRemoteRooms(BRIDGE, keyOf(registration), []);

		expect(await bridges.remoteRooms(keyOf(registration))).toEqual([]);
	});
});

const installed = async (): Promise<BridgeRegistration> => {
	return bridges.install(COMMUNITY, ADMIN, BRIDGE, "bolt.example.com");
};

describe("installing", () => {
	it("registers a bridge by identity with no links or open channels", async () => {
		const registration = await installed();

		expect(registration).toMatchObject({
			community: COMMUNITY,
			bridge: BRIDGE,
			platform: "external",
			remoteSpace: COMMUNITY,
			remoteSpaceName: "bolt.example.com",
			links: [],
			channels: [],
			enabled: true,
			createdBy: ADMIN,
		});

		expect(await bridges.registrationsHeldBy(BRIDGE)).toHaveLength(1);
	});

	it("refuses to install the same bridge twice", async () => {
		await installed();

		await expectFailure(installed(), "alreadyRegistered");
	});

	it("installs next to a pairing of the same bridge", async () => {
		await paired();

		await expect(installed()).resolves.toMatchObject({ remoteSpace: COMMUNITY });
	});
});

describe("open channels", () => {
	const open = async (channels: string[]): Promise<BridgeRegistration> => {
		const registration = await installed();

		return bridges.update(keyOf(registration), { channels });
	};

	it("lists readable text channels without a voice.chat grant", async () => {
		await database.db
			.update(database.tables.channels)
			.set({ visibleToRoles: ["mods"] })
			.where(eq(database.tables.channels.space, RANDOM));

		const registration = await open([GENERAL]);
		const channels = await bridges.listChannels(BRIDGE, keyOf(registration));

		expect(channels.map((channel) => [channel.row.space, channel.open])).toEqual([[GENERAL, true]]);
	});

	describe("voice channel discovery", () => {
		const everyone = "3lkroleall001";

		beforeEach(async () => {
			await database.db.insert(database.tables.roles).values({
				community: COMMUNITY,
				rkey: everyone,
				name: "Everyone",
				isDefault: true,
				permissions: ["channel.view", "voice.chat"],
				position: 0,
			});
		});

		it("lists a public voice chat before the bridge has opened it", async () => {
			const registration = await installed();
			const channels = await bridges.listChannels(BRIDGE, keyOf(registration));

			expect(channels.find((channel) => channel.row.space === VOICE)).toMatchObject({
				open: false,
			});
		});

		it("lets a channel allow voice.chat denied to the default role by its category", async () => {
			const category = "3lkcategory01";

			await database.db.insert(database.tables.categories).values({
				community: COMMUNITY,
				rkey: category,
				name: "Chat",
				permissionOverrides: [{ role: everyone, allow: [], deny: ["voice.chat"] }],
			});

			await database.db
				.update(database.tables.channels)
				.set({ category })
				.where(eq(database.tables.channels.space, VOICE));

			const registration = await installed();
			const denied = await bridges.listChannels(BRIDGE, keyOf(registration));

			expect(denied.map((channel) => channel.row.space)).not.toContain(VOICE);

			await database.db
				.update(database.tables.channels)
				.set({ permissionOverrides: [{ role: everyone, allow: ["voice.chat"], deny: [] }] })
				.where(eq(database.tables.channels.space, VOICE));

			const allowed = await bridges.listChannels(BRIDGE, keyOf(registration));

			expect(allowed.map((channel) => channel.row.space)).toContain(VOICE);
		});

		it("omits voice chat when the default role cannot view its channel", async () => {
			await database.db
				.update(database.tables.channels)
				.set({ permissionOverrides: [{ role: everyone, allow: [], deny: ["channel.view"] }] })
				.where(eq(database.tables.channels.space, VOICE));

			const registration = await installed();
			const channels = await bridges.listChannels(BRIDGE, keyOf(registration));

			expect(channels.map((channel) => channel.row.space)).not.toContain(VOICE);
		});

		it("ignores a personal chat denial when listing voice channels", async () => {
			const category = "3lkcategory01";

			await database.db.insert(database.tables.categories).values({
				community: COMMUNITY,
				rkey: category,
				name: "Chat",
				permissionOverrides: [{ member: MEMBER, allow: [], deny: ["voice.chat"] }],
			});

			await database.db.update(database.tables.channels).set({ category });

			const registration = await installed();
			const channels = await bridges.listChannels(BRIDGE, keyOf(registration));

			expect(channels.map((channel) => channel.row.space)).toContain(VOICE);
		});
	});

	it("lists channels for a bridge with no links or open channels", async () => {
		const registration = await installed();
		const channels = await bridges.listChannels(BRIDGE, keyOf(registration));

		expect(channels.map((channel) => [channel.row.space, channel.open])).toEqual([
			[GENERAL, false],
			[RANDOM, false],
		]);
	});

	it("refuses to list channels for another bridge's registration", async () => {
		const registration = await installed();

		await expectFailure(bridges.listChannels(OTHER_BRIDGE, keyOf(registration)), "forbidden");
	});

	it("refuses an open channel the community does not have", async () => {
		const missing = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkmissing001");

		await expectFailure(open([missing]), "channelNotFound");
	});

	it("lets the bridge read and post in an open channel", async () => {
		const registration = await open([GENERAL]);

		expect(await bridges.mayRead(BRIDGE, GENERAL)).toBe(true);
		expect(await bridges.mayRead(BRIDGE, RANDOM)).toBe(false);

		await bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "bridge created",
		});

		expect(await messages()).toHaveLength(1);
	});

	it("revokes reading and posting when the channel is closed again", async () => {
		const registration = await open([GENERAL]);

		await bridges.update(keyOf(registration), { channels: [] });

		expect(await bridges.mayRead(BRIDGE, GENERAL)).toBe(false);

		await expectFailure(
			bridges.postMessage(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				author: ALICE,
				text: "too late",
			}),
			"channelNotLinked",
		);
	});
});

describe("bridged messages", () => {
	it("writes a message as the community with the remote author attached", async () => {
		const registration = await linked();

		const { rkey } = await bridges.postMessage(BRIDGE, {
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

	it("refuses a channel that is not linked", async () => {
		const registration = await linked();

		await expectFailure(
			bridges.postMessage(BRIDGE, {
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
			bridges.postMessage(OTHER_BRIDGE, {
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

		await bridges.update(keyOf(registration), { enabled: false });

		await expectFailure(
			bridges.postMessage(BRIDGE, {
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

		await bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "from the future",
			createdAt: "2030-01-01T00:00:00.000Z",
		});

		const [row] = await messages();

		expect(row?.createdAt).toBe(clock.toISOString());
	});

	it("edits and deletes its own messages", async () => {
		const registration = await linked();

		const { rkey } = await bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "first",
		});

		await bridges.editMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			rkey,
			text: "second",
		});

		const [edited] = await messages();

		expect(edited?.text).toBe("second");
		expect(edited?.updatedAt).toBe(clock.toISOString());
		expect(edited?.bridged?.remoteId).toBe("alice-1");

		await bridges.deleteMessage(BRIDGE, { ...keyOf(registration), channel: GENERAL, rkey });
		expect(await messages()).toEqual([]);
	});

	it("refuses to edit a community message that no bridge wrote", async () => {
		const registration = await linked();

		const { rkey } = await writer.put(COMMUNITY, {
			space: GENERAL,
			collection: "social.colibri.beta.message",
			record: {
				$type: "social.colibri.beta.message",
				text: "an announcement",
				createdAt: clock.toISOString(),
			},
		});

		await expectFailure(
			bridges.editMessage(BRIDGE, { ...keyOf(registration), channel: GENERAL, rkey, text: "x" }),
			"notBridged",
		);
	});

	it("stops accepting writes once the registration is revoked", async () => {
		const registration = await linked();

		await bridges.revoke(keyOf(registration));

		expect(await bridges.registrationsHeldBy(BRIDGE)).toEqual([]);

		await expectFailure(
			bridges.postMessage(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				author: ALICE,
				text: "too late",
			}),
			"registrationNotFound",
		);
	});

	it("rate limits a registration that writes too quickly", async () => {
		bridges = createBridges({ capacity: 2, refillPerSecond: 0 });

		const registration = await linked();

		const post = () => {
			return bridges.postMessage(BRIDGE, {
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

		const { rkey } = await bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "react to me",
		});

		const target = { did: COMMUNITY, rkey };

		await bridges.addReaction(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			target,
			emoji: "👍",
		});

		await bridges.addReaction(BRIDGE, {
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

		const { rkey } = await bridges.postMessage(BRIDGE, {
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

		const added = await bridges.addReaction(BRIDGE, reaction);

		await expectFailure(bridges.addReaction(BRIDGE, reaction), "alreadyReacted");

		const removed = await bridges.removeReaction(BRIDGE, {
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
		return database.db
			.select()
			.from(database.tables.records)
			.then((rows) => rows.filter((row) => row.collection === COLLECTIONS.reaction));
	};

	it("writes a reaction with both the target reference and its uri", async () => {
		const registration = await linked();

		const { rkey } = await bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "react to me",
		});

		const uri = `${GENERAL}/${COMMUNITY}/${COLLECTIONS.message}/${rkey}`;

		const added = await bridges.addReaction(BRIDGE, {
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

		const removed = await bridges.removeReaction(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			rkey: added.rkey,
		});

		expect(removed).toMatchObject({ target: { did: COMMUNITY, rkey }, uri });
	});

	it("ignores a reaction uri that points into another channel", async () => {
		const registration = await linked();
		const target = { did: COMMUNITY, rkey: "3lkrightarget" };

		const added = await bridges.addReaction(BRIDGE, {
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

		await bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "replying",
			parent,
		});

		const [row] = await messages();

		expect(row).toMatchObject({ parentAuthor: MEMBER, parentRkey: parent.rkey });

		const [record] = await database.db
			.select()
			.from(database.tables.records)
			.then((rows) => rows.filter((entry) => entry.collection === COLLECTIONS.message));

		expect(record?.value).toMatchObject({
			parent,
			parentUri: `${GENERAL}/${MEMBER}/${COLLECTIONS.message}/${parent.rkey}`,
		});
	});
});

const openThread = async (
	skey: string,
	channel: string,
	extra: Record<string, unknown> = {},
): Promise<string> => {
	const space = threadSpace(COMMUNITY, skey);

	await writer.put(COMMUNITY, {
		space,
		collection: COLLECTIONS.thread,
		rkey: SELF,
		record: {
			$type: COLLECTIONS.thread,
			name: skey,
			channel,
			createdBy: COMMUNITY,
			createdAt: clock.toISOString(),
			...extra,
		},
	});

	return space;
};

describe("bridged threads", () => {
	it("writes into a thread beside a linked channel", async () => {
		const registration = await linked();
		const thread = await openThread("3lkthread0001", GENERAL);

		await bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: thread,
			author: ALICE,
			text: "in a thread",
		});

		expect(await bridges.mayRead(BRIDGE, thread)).toBe(true);

		const [row] = await messages();

		expect(row).toMatchObject({ space: thread, author: COMMUNITY });
	});

	it("refuses private threads and threads beside unlinked channels", async () => {
		const registration = await linked();
		const secret = await openThread("3lkthread0002", GENERAL, { visibleToMembers: [ADMIN] });
		const elsewhere = await openThread("3lkthread0003", RANDOM);

		for (const channel of [secret, elsewhere]) {
			expect(await bridges.mayRead(BRIDGE, channel)).toBe(false);

			await expectFailure(
				bridges.postMessage(BRIDGE, { ...keyOf(registration), channel, author: ALICE, text: "x" }),
				"channelNotLinked",
			);
		}
	});

	it("opens threads only beside a linked channel, never inside a thread", async () => {
		const registration = await linked();
		const thread = await openThread("3lkthread0004", GENERAL);

		expect((await bridges.threadOpener(BRIDGE, keyOf(registration), GENERAL)).id).toBe(
			registration.id,
		);

		await expectFailure(
			bridges.threadOpener(BRIDGE, keyOf(registration), thread),
			"channelNotLinked",
		);

		await expectFailure(
			bridges.threadOpener(BRIDGE, keyOf(registration), GENERAL, {
				did: COMMUNITY,
				rkey: "3lkmissing001",
			}),
			"messageNotFound",
		);
	});

	it("opens threads beside an open channel", async () => {
		const registration = await bridges.update(keyOf(await installed()), { channels: [GENERAL] });
		const thread = await openThread("3lkthread0007", GENERAL);

		expect((await bridges.threadOpener(BRIDGE, keyOf(registration), GENERAL)).id).toBe(
			registration.id,
		);

		await expectFailure(
			bridges.threadOpener(BRIDGE, keyOf(registration), RANDOM),
			"channelNotLinked",
		);

		await expectFailure(
			bridges.threadOpener(BRIDGE, keyOf(registration), thread),
			"channelNotLinked",
		);
	});

	it("changes only threads opened for the calling registration", async () => {
		const registration = await linked();

		const own = await openThread("3lkthread0005", GENERAL, {
			bridged: { registration: registration.id, platform: "chat", remoteId: "t-1", name: "Alice" },
		});

		const members = await openThread("3lkthread0006", GENERAL);

		expect((await bridges.ownThread(BRIDGE, keyOf(registration), own)).record.name).toBe(
			"3lkthread0005",
		);

		await expectFailure(bridges.ownThread(BRIDGE, keyOf(registration), members), "notBridged");
		await expectFailure(bridges.ownThread(BRIDGE, keyOf(registration), GENERAL), "threadNotFound");
		await expectFailure(bridges.ownThread(OTHER_BRIDGE, keyOf(registration), own), "forbidden");
	});
});

describe("member lookup", () => {
	const MOD = "3lkrolemod001";
	const HELPER = "3lkrolehelp01";

	const seedMember = async (did: string, roles: string[]) => {
		await database.db.insert(database.tables.members).values({
			community: COMMUNITY,
			did,
			roles,
			joinedAt: clock.toISOString(),
		});
	};

	beforeEach(async () => {
		await database.db.insert(database.tables.roles).values([
			{
				community: COMMUNITY,
				rkey: HELPER,
				name: "Helper",
				permissions: ["label.apply"],
				position: 1,
			},
			{
				community: COMMUNITY,
				rkey: MOD,
				name: "Mod",
				permissions: ["member.kick"],
				position: 5,
			},
		]);
	});

	it("reports a member's roles highest first and their permissions", async () => {
		const registration = await linked();

		await seedMember(MEMBER, [HELPER, MOD]);

		const standing = await bridges.member(BRIDGE, keyOf(registration), MEMBER);

		expect(standing).toMatchObject({ did: MEMBER, member: true, owner: false });
		expect(standing.roles.map((role) => role.rkey)).toEqual([MOD, HELPER]);

		expect(standing.permissions).toEqual(
			expect.arrayContaining(["member.kick", "label.apply", "message.send"]),
		);
	});

	it("applies the channel's overrides when a channel is given", async () => {
		const registration = await linked();

		await seedMember(MEMBER, [HELPER]);

		await database.db
			.update(database.tables.channels)
			.set({ permissionOverrides: [{ role: HELPER, allow: [], deny: ["message.send"] }] })
			.where(eq(database.tables.channels.space, GENERAL));

		const everywhere = await bridges.member(BRIDGE, keyOf(registration), MEMBER);
		const inGeneral = await bridges.member(BRIDGE, keyOf(registration), MEMBER, GENERAL);

		expect(everywhere.permissions).toContain("message.send");
		expect(inGeneral.permissions).not.toContain("message.send");
		expect(inGeneral.permissions).toContain("channel.view");
	});

	it("reports outsiders and banned members as non-members with nothing held", async () => {
		const registration = await linked();
		const banned = "did:plc:bannedxxxxxxxxxxxxxxxxxxxxxx";

		await seedMember(banned, [MOD]);

		await database.db.insert(database.tables.moderationLog).values({
			community: COMMUNITY,
			rkey: "3lkban0000001",
			action: "ban",
			subject: banned,
			createdBy: ADMIN,
			createdAt: clock.toISOString(),
		});

		for (const did of [ALICE_DID, banned]) {
			expect(await bridges.member(BRIDGE, keyOf(registration), did)).toEqual({
				did,
				member: false,
				owner: false,
				roles: [],
				permissions: [],
			});
		}
	});

	it("accepts open channels and threads beside them, and refuses other channels", async () => {
		const registration = await bridges.update(keyOf(await installed()), { channels: [GENERAL] });
		const thread = await openThread("3lkthread0008", GENERAL);

		await seedMember(MEMBER, []);

		for (const channel of [GENERAL, thread]) {
			await expect(
				bridges.member(BRIDGE, keyOf(registration), MEMBER, channel),
			).resolves.toMatchObject({ member: true });
		}

		await expectFailure(
			bridges.member(BRIDGE, keyOf(registration), MEMBER, RANDOM),
			"channelNotLinked",
		);
	});

	it("refuses another bridge and a paused registration", async () => {
		const registration = await linked();

		await expectFailure(bridges.member(OTHER_BRIDGE, keyOf(registration), MEMBER), "forbidden");

		await bridges.update(keyOf(registration), { enabled: false });

		await expectFailure(bridges.member(BRIDGE, keyOf(registration), MEMBER), "disabled");
	});
});

describe("leaving", () => {
	it("lets a bridge revoke its own registration and nobody else's", async () => {
		const registration = await linked();

		await expectFailure(bridges.leave(OTHER_BRIDGE, keyOf(registration)), "forbidden");
		expect((await bridges.leave(BRIDGE, keyOf(registration))).id).toBe(registration.id);
		expect(await bridges.registrationsHeldBy(BRIDGE)).toEqual([]);
	});
});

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

		await bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: { ...ALICE, avatar: old },
			text: "alice",
		});

		await bridges.postMessage(BRIDGE, {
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

		const replaced = await bridges.replaceAvatar(BRIDGE, {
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

		const threadRecord = await writer.currentRecord(COMMUNITY, thread, COLLECTIONS.thread, SELF);

		expect(threadRecord?.bridged).toMatchObject({ avatar: { ref: { $link: NEW_CID } } });
	});

	it("rewrites one batch per channel and leaves other registrations alone", async () => {
		const registration = await bridges.update(keyOf(await paired()), {
			links: [
				{ channel: GENERAL, remoteRoom: "room-1", remoteName: "general" },
				{ channel: RANDOM, remoteRoom: "room-2", remoteName: "random" },
			],
		});

		const { code } = await bridges.createPairing(BRIDGE, {
			...REMOTE,
			remoteSpace: "server-2",
		});

		const other = await bridges.update(keyOf(await bridges.redeemPairing(COMMUNITY, ADMIN, code)), {
			links: [{ channel: GENERAL, remoteRoom: "room-3", remoteName: "general" }],
		});

		for (const channel of [GENERAL, GENERAL, RANDOM]) {
			await bridges.postMessage(BRIDGE, {
				...keyOf(registration),
				channel,
				author: { ...ALICE, avatar: blob(OLD_CID) },
				text: "alice",
			});
		}

		await bridges.postMessage(BRIDGE, {
			...keyOf(other),
			channel: GENERAL,
			author: { ...ALICE, avatar: blob(OLD_CID) },
			text: "elsewhere",
		});

		pdsCalls.length = 0;

		const replaced = await bridges.replaceAvatar(BRIDGE, {
			...keyOf(registration),
			remoteId: "alice-1",
			avatar: blob(NEW_CID),
		});

		expect(replaced.messages).toHaveLength(3);
		expect(pdsCalls).toEqual(["applyWrites", "applyWrites"]);

		const rows = await messages();

		expect(rows.find((row) => row.text === "elsewhere")?.bridged?.avatar).toMatchObject({
			ref: { $link: OLD_CID },
		});
	});

	it("removes the avatar when none is given and skips records already up to date", async () => {
		const registration = await linked();

		await bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: { ...ALICE, avatar: blob(OLD_CID) },
			text: "alice",
		});

		const removed = await bridges.replaceAvatar(BRIDGE, {
			...keyOf(registration),
			remoteId: "alice-1",
		});

		const again = await bridges.replaceAvatar(BRIDGE, {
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
			bridges.replaceAvatar(OTHER_BRIDGE, { ...keyOf(registration), remoteId: "alice-1" }),
			"forbidden",
		);
	});

	it("posts without the avatar when the host lost its blob", async () => {
		const registration = await linked();

		missingBlobs.add(OLD_CID);

		const written = await bridges.postMessage(BRIDGE, {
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

		await bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: { ...ALICE, avatar: blob(OLD_CID) },
			text: "alice",
		});

		missingBlobs.add(NEW_CID);

		await expectFailure(
			bridges.replaceAvatar(BRIDGE, {
				...keyOf(registration),
				remoteId: "alice-1",
				avatar: blob(NEW_CID),
			}),
			"blobNotFound",
		);
	});
});

describe("moderation mirroring", () => {
	const memberMessage = async () => {
		await applyChange(
			{ db: database.db, tables: database.tables, now: () => clock.toISOString() },
			{
				space: GENERAL,
				author: MEMBER,
				puts: [
					{
						collection: COLLECTIONS.message,
						rkey: "3lkmember0001",
						cid: "bafymember",
						value: { $type: COLLECTIONS.message, text: "hi", createdAt: clock.toISOString() },
					},
				],
				deletes: [],
			},
		);

		return { did: MEMBER, rkey: "3lkmember0001" };
	};

	it("refuses to hide messages until an admin turns mirroring on", async () => {
		const registration = await linked();
		const subject = await memberMessage();
		const input = { ...keyOf(registration), channel: GENERAL, subject };

		await expectFailure(bridges.hideable(BRIDGE, input), "moderationMirrorOff");

		const mirrored = await bridges.update(keyOf(registration), { mirrorModeration: true });

		expect(mirrored.mirrorModeration).toBe(true);
		expect((await bridges.hideable(BRIDGE, input)).id).toBe(registration.id);
	});

	it("refuses to hide community messages and messages that do not exist", async () => {
		const registration = await linked();

		await bridges.update(keyOf(registration), { mirrorModeration: true });

		const { rkey } = await bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: ALICE,
			text: "relayed",
		});

		await expectFailure(
			bridges.hideable(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				subject: { did: COMMUNITY, rkey },
			}),
			"notBridged",
		);

		await expectFailure(
			bridges.hideable(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				subject: { did: MEMBER, rkey: "3lkmissing001" },
			}),
			"recordNotFound",
		);
	});
});

describe("history import", () => {
	const SINCE = "2026-09-01T00:00:00.000Z";

	const requested = async (since?: string): Promise<BridgeRegistration> => {
		const registration = await paired();

		return bridges.update(keyOf(registration), {
			links: [
				{
					channel: GENERAL,
					remoteRoom: "room-1",
					remoteName: "general",
					backfill: { ...(since ? { since } : {}), requestedAt: clock.toISOString() },
				},
			],
		});
	};

	const earlier = (remoteMessage: string, createdAt: string) => {
		return {
			author: ALICE,
			text: `sent ${createdAt}`,
			remoteMessage,
			createdAt,
		};
	};

	it("writes imported messages at their original time, ordered among live ones", async () => {
		const registration = await requested(SINCE);

		const live = await bridges.postMessage(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			author: BOB,
			text: "live",
		});

		const results = await bridges.importMessages(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			messages: [
				earlier("old-1", "2026-09-05T08:00:00.000Z"),
				earlier("old-2", "2026-09-10T08:00:00.000Z"),
			],
		});

		const [first, second] = results.map((result) => result.rkey);

		expect(results.map((result) => result.remoteMessage)).toEqual(["old-1", "old-2"]);
		expect(first && second && first < second && second < live.rkey).toBe(true);

		const rows = await messages();

		expect(rows.find((row) => row.rkey === first)).toMatchObject({
			createdAt: "2026-09-05T08:00:00.000Z",
			bridged: { remoteMessage: "old-1", imported: true },
		});
	});

	it("keeps one record when the same message is imported twice", async () => {
		const registration = await requested();

		const input = {
			...keyOf(registration),
			channel: GENERAL,
			messages: [earlier("old-1", "2020-01-01T00:00:00.000Z")],
		};

		const [first] = await bridges.importMessages(BRIDGE, input);
		const [again] = await bridges.importMessages(BRIDGE, input);

		expect(again?.rkey).toBe(first?.rkey);
		expect(await messages()).toHaveLength(1);
	});

	it("writes a whole import request to the host in one commit", async () => {
		const registration = await requested();

		pdsCalls.length = 0;

		await bridges.importMessages(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			messages: [
				earlier("old-1", "2026-09-05T08:00:00.000Z"),
				earlier("old-2", "2026-09-06T08:00:00.000Z"),
				earlier("old-3", "2026-09-07T08:00:00.000Z"),
			],
		});

		expect(pdsCalls).toEqual(["applyWrites"]);
		expect(await messages()).toHaveLength(3);
	});

	it("updates messages it already imported instead of creating them again", async () => {
		const registration = await requested();

		pdsCalls.length = 0;

		const input = {
			...keyOf(registration),
			channel: GENERAL,
			messages: [earlier("old-1", "2020-01-01T00:00:00.000Z")],
		};

		await bridges.importMessages(BRIDGE, input);
		await bridges.importMessages(BRIDGE, input);

		expect(pdsCalls).toEqual(["applyWrites", "applyWrites"]);
	});

	it("falls back to one write per message when the host refuses the batch", async () => {
		const lost = "bafkreif62j6x5eug3jub6ympnpsoqzzz5wrqnvxzrna4c4watqfkdxms4e";

		missingBlobs.add(lost);

		const registration = await requested();

		pdsCalls.length = 0;

		const results = await bridges.importMessages(BRIDGE, {
			...keyOf(registration),
			channel: GENERAL,
			messages: [
				{
					...earlier("old-1", "2026-09-05T08:00:00.000Z"),
					author: {
						...ALICE,
						avatar: {
							$type: "blob" as const,
							ref: { $link: lost },
							mimeType: "image/png",
							size: 1,
						},
					},
				},
				earlier("old-2", "2026-09-06T08:00:00.000Z"),
			],
		});

		expect(pdsCalls[0]).toBe("applyWrites");
		expect(pdsCalls.slice(1).every((call) => call === "putRecord")).toBe(true);

		const rows = await messages();

		expect(rows).toHaveLength(2);

		expect(rows.find((row) => row.bridged?.remoteMessage === "old-1")?.bridged).not.toHaveProperty(
			"avatar",
		);

		expect(results.map((result) => [result.remoteMessage, result.avatarDropped])).toEqual([
			["old-1", true],
			["old-2", undefined],
		]);
	});

	it("refuses an import no admin asked for", async () => {
		const registration = await linked();

		await expectFailure(
			bridges.importMessages(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				messages: [earlier("old-1", "2026-09-05T08:00:00.000Z")],
			}),
			"backfillNotRequested",
		);
	});

	it("refuses messages outside the requested range", async () => {
		const registration = await requested(SINCE);

		const importing = (createdAt: string) => {
			return bridges.importMessages(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				messages: [earlier("old-1", createdAt)],
			});
		};

		await expectFailure(importing("2026-08-31T23:59:59.000Z"), "outsideBackfillRange");
		await expectFailure(importing("2026-09-24T12:00:01.000Z"), "outsideBackfillRange");
		expect(await messages()).toHaveLength(0);
	});

	it("tells the bridge when the import budget refills", async () => {
		bridges = createBridges(undefined, { capacity: 4, refillPerSecond: 0.5 });

		const registration = await requested();

		const importing = (count: number) => {
			return bridges.importMessages(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				messages: Array.from({ length: count }, (_, index) =>
					earlier(`refill-${count}-${index}`, "2026-09-05T08:00:00.000Z"),
				),
			});
		};

		await importing(3);

		await expect(importing(3)).rejects.toMatchObject({
			failure: "rateLimited",
			retryAfterSeconds: 4,
		});
	});

	it("charges blob uploads to a per-community budget", async () => {
		bridges = createBridges(undefined, undefined, { capacity: 2, refillPerSecond: 0.25 });

		const registration = await linked();

		const upload = () => {
			return bridges.uploadBlob(BRIDGE, keyOf(registration), new Uint8Array([1]), "image/png");
		};

		await upload();
		await upload();
		await expect(upload()).rejects.toMatchObject({ failure: "rateLimited", retryAfterSeconds: 4 });
	});

	it("charges imports to their own budget", async () => {
		bridges = createBridges(
			{ capacity: 1, refillPerSecond: 0 },
			{ capacity: 3, refillPerSecond: 0 },
		);

		const registration = await requested();

		const importing = (count: number) => {
			return bridges.importMessages(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				messages: Array.from({ length: count }, (_, index) =>
					earlier(`old-${count}-${index}`, "2026-09-05T08:00:00.000Z"),
				),
			});
		};

		await importing(3);
		await expectFailure(importing(1), "rateLimited");
		await expect(importing(1)).rejects.toMatchObject({ retryAfterSeconds: 60 });

		await expect(
			bridges.postMessage(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				author: BOB,
				text: "live",
			}),
		).resolves.toMatchObject({ rkey: expect.any(String) });
	});

	it("gives communities with a rate limit key a larger import budget", async () => {
		let keyed = true;

		bridges = new Bridges({
			db: database.db,
			tables: database.tables,
			loader: new CommunityLoader({ db: database.db, tables: database.tables }),
			writer,
			now: () => clock,
			importRateLimit: { capacity: 1, refillPerSecond: 0 },
			keyedImportRateLimit: { capacity: 3, refillPerSecond: 0 },
			hasRateLimitKey: async (community) => keyed && community === COMMUNITY,
		});

		const registration = await requested();

		const importing = (label: string, count: number) => {
			return bridges.importMessages(BRIDGE, {
				...keyOf(registration),
				channel: GENERAL,
				messages: Array.from({ length: count }, (_, index) =>
					earlier(`${label}-${index}`, "2026-09-05T08:00:00.000Z"),
				),
			});
		};

		await importing("keyed", 3);
		await expectFailure(importing("over", 1), "rateLimited");

		keyed = false;

		await importing("plain", 1);
		await expectFailure(importing("plain-over", 1), "rateLimited");
	});

	it("shows progress only for the import currently requested", async () => {
		const registration = await requested(SINCE);

		const report = {
			...keyOf(registration),
			channel: GENERAL,
			requestedAt: clock.toISOString(),
			state: "running" as const,
			imported: 40,
			from: SINCE,
			until: clock.toISOString(),
			reached: "2026-09-12T00:00:00.000Z",
		};

		await bridges.reportBackfill(BRIDGE, report);

		expect(await bridges.backfills(registration)).toEqual([
			expect.objectContaining({ channel: GENERAL, imported: 40, state: "running" }),
		]);

		await expectFailure(
			bridges.reportBackfill(BRIDGE, { ...report, requestedAt: SINCE }),
			"backfillNotRequested",
		);

		clock = new Date("2026-09-25T12:00:00.000Z");

		const again = await bridges.update(keyOf(registration), {
			links: [
				{
					channel: GENERAL,
					remoteRoom: "room-1",
					remoteName: "general",
					backfill: { since: SINCE, requestedAt: clock.toISOString() },
				},
			],
		});

		expect(await bridges.backfills(again)).toEqual([]);
	});

	it("keeps why an import failed until the bridge reports again", async () => {
		const registration = await requested(SINCE);

		const report = {
			...keyOf(registration),
			channel: GENERAL,
			requestedAt: clock.toISOString(),
			state: "failed" as const,
			imported: 0,
			from: SINCE,
			until: clock.toISOString(),
			failure: "noAccess" as const,
		};

		await bridges.reportBackfill(BRIDGE, report);

		expect(await bridges.backfills(registration)).toEqual([
			expect.objectContaining({ state: "failed", failure: "noAccess" }),
		]);

		const { failure: _failure, ...running } = report;

		await bridges.reportBackfill(BRIDGE, { ...running, state: "running" });

		expect(await bridges.backfills(registration)).toEqual([
			expect.objectContaining({ state: "running", failure: null }),
		]);
	});

	describe("stored progress", () => {
		const reportFor = (registration: BridgeRegistration) => {
			return {
				...keyOf(registration),
				channel: GENERAL,
				requestedAt: clock.toISOString(),
				state: "running" as const,
				imported: 40,
				from: SINCE,
				until: clock.toISOString(),
			};
		};

		const storedChannels = async () => {
			const rows = await database.db.select().from(database.tables.bridgeBackfills);

			return rows.map((row) => ({ channel: row.channel, requestedAt: row.requestedAt }));
		};

		it("keeps the progress of the import a link still asks for", async () => {
			const registration = await requested(SINCE);

			await bridges.reportBackfill(BRIDGE, reportFor(registration));

			await bridges.update(keyOf(registration), {
				links: registration.links,
				enabled: false,
			});

			expect(await storedChannels()).toEqual([
				{ channel: GENERAL, requestedAt: clock.toISOString() },
			]);
		});

		it("drops the progress when an admin asks for a new import", async () => {
			const registration = await requested(SINCE);

			await bridges.reportBackfill(BRIDGE, reportFor(registration));

			clock = new Date("2026-09-25T12:00:00.000Z");

			await bridges.update(keyOf(registration), {
				links: [
					{
						channel: GENERAL,
						remoteRoom: "room-1",
						remoteName: "general",
						backfill: { since: SINCE, requestedAt: clock.toISOString() },
					},
				],
			});

			expect(await storedChannels()).toEqual([]);
		});

		it("drops the progress when an admin unlinks the channel", async () => {
			const registration = await requested(SINCE);

			await bridges.reportBackfill(BRIDGE, reportFor(registration));
			await bridges.update(keyOf(registration), { links: [] });

			expect(await storedChannels()).toEqual([]);
		});

		it("drops the progress when the registration is revoked", async () => {
			const registration = await requested(SINCE);

			await bridges.reportBackfill(BRIDGE, reportFor(registration));
			await bridges.revoke(keyOf(registration));

			expect(await storedChannels()).toEqual([]);
		});
	});
});
