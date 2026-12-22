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
import { afterEach, beforeEach, expect, vi } from "vitest";
import { admitCommunityWrites } from "../admission.js";
import type { CommunityCredentials } from "../credentials.js";
import { CommunityLoader } from "../loader.js";
import { CommunityWriter } from "../writes.js";
import { type BridgeFailure, type BridgeRegistration, Bridges } from "./index.js";

type BridgesTestState = {
	database: TestDatabase;
	bridges: Bridges;
	writer: CommunityWriter;
	clock: Date;
	missingBlobs: Set<string>;
	refusedKeys: Set<string>;
	stored: Set<string>;
	pdsCalls: string[];
};

export const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
export const ADMIN = "did:plc:adminxxxxxxxxxxxxxxxxxxxxxxx";
export const BRIDGE = "did:plc:bridgexxxxxxxxxxxxxxxxxxxxxx";
export const OTHER_BRIDGE = "did:plc:otherbridgexxxxxxxxxxxxxxxx";
const SPACES = communitySpaces(COMMUNITY);
export const GENERAL = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannel001");
export const RANDOM = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkchannel002");
export const VOICE = channelSpace(COMMUNITY, SPACE_TYPES.channelVoice, "3lkchannel003");
export const MEMBER = "did:plc:memberxxxxxxxxxxxxxxxxxxxxxx";
export const ALICE_DID = "did:plc:alicexxxxxxxxxxxxxxxxxxxxxxx";
export const REMOTE = { platform: "chat", remoteSpace: "server-1", remoteSpaceName: "Server One" };
export const ALICE = { id: "alice-1", name: "Alice" };
export const BOB = { id: "bob-1", name: "Bob" };

export const t = {} as BridgesTestState;

const missingAvatar = (record: Record<string, unknown>): string | undefined => {
	const bridged = record.bridged as { avatar?: { ref: { $link: string } } } | undefined;
	const avatar = bridged?.avatar?.ref.$link;

	return avatar && t.missingBlobs.has(avatar) ? avatar : undefined;
};

const checkKey = (rkey: string, method: string): void => {
	if (!t.refusedKeys.has(rkey)) return;

	throw new XrpcError(400, "InvalidRequest", "Unacceptable slur in record key", method);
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
			t.pdsCalls.push("putRecord");
			checkKey(write.rkey, "com.atproto.space.putRecord");

			const avatar = missingAvatar(write.record);

			if (avatar) {
				throw new XrpcError(
					400,
					"InvalidRequest",
					`Could not find blob: ${avatar}`,
					"com.atproto.space.putRecord",
				);
			}

			t.stored.add(`${write.collection} ${write.rkey}`);

			return {
				uri: `at://${COMMUNITY}/${write.collection}/${write.rkey}`,
				cid: `bafy${write.rkey}`,
			};
		},
		applyWrites: async (_session: unknown, params: { writes: FakeWrite[] }) => {
			t.pdsCalls.push("applyWrites");

			for (const write of params.writes) {
				checkKey(write.rkey, "com.atproto.space.applyWrites");

				const avatar = missingAvatar(write.value);
				const key = `${write.collection} ${write.rkey}`;
				const creates = write.$type === "com.atproto.space.applyWrites#create";

				if (avatar || (creates && t.stored.has(key))) {
					throw new XrpcError(
						400,
						"InvalidRequest",
						avatar ? `Could not find blob: ${avatar}` : `Record already exists: ${key}`,
						"com.atproto.space.applyWrites",
					);
				}
			}

			for (const write of params.writes) t.stored.add(`${write.collection} ${write.rkey}`);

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

export const expectFailure = async (work: Promise<unknown>, failure: BridgeFailure) => {
	await expect(work).rejects.toMatchObject({ name: "BridgeError", failure });
};

type Limit = { capacity: number; refillPerSecond: number };

export const createBridges = (
	rateLimit?: Limit,
	importRateLimit?: Limit,
	blobRateLimit?: Limit,
) => {
	return new Bridges({
		db: t.database.db,
		tables: t.database.tables,
		loader: new CommunityLoader({ db: t.database.db, tables: t.database.tables }),
		writer: t.writer,
		now: () => t.clock,
		...(rateLimit ? { rateLimit } : {}),
		...(importRateLimit ? { importRateLimit } : {}),
		...(blobRateLimit ? { blobRateLimit } : {}),
	});
};

export const paired = async (): Promise<BridgeRegistration> => {
	const { code } = await t.bridges.createPairing(BRIDGE, REMOTE);

	return t.bridges.redeemPairing(COMMUNITY, ADMIN, code);
};

export const linked = async (): Promise<BridgeRegistration> => {
	const registration = await paired();

	return t.bridges.update(
		{ community: COMMUNITY, registration: registration.id },
		{ links: [{ channel: GENERAL, remoteRoom: "room-1", remoteName: "general" }] },
	);
};

export const keyOf = (registration: BridgeRegistration) => {
	return {
		community: COMMUNITY,
		registration: registration.id,
	};
};

export const deleteChannel = async (space: string) => {
	await t.database.db
		.delete(t.database.tables.channels)
		.where(eq(t.database.tables.channels.space, space));
};

export const messages = () => {
	return t.database.db.select().from(t.database.tables.messages);
};

export const reactions = () => {
	return t.database.db.select().from(t.database.tables.reactions);
};

export const installed = async (): Promise<BridgeRegistration> => {
	return t.bridges.install(COMMUNITY, ADMIN, BRIDGE, "bolt.example.com");
};

export const openThread = async (
	skey: string,
	channel: string,
	extra: Record<string, unknown> = {},
): Promise<string> => {
	const space = threadSpace(COMMUNITY, skey);

	await t.writer.put(COMMUNITY, {
		space,
		collection: COLLECTIONS.thread,
		rkey: SELF,
		record: {
			$type: COLLECTIONS.thread,
			name: skey,
			channel,
			createdBy: COMMUNITY,
			createdAt: t.clock.toISOString(),
			...extra,
		},
	});

	return space;
};

export const useBridgesHarness = (): void => {
	beforeEach(async () => {
		t.database = await openTestDatabase();
		t.clock = new Date("2026-09-24T12:00:00.000Z");
		t.missingBlobs = new Set();
		t.refusedKeys = new Set();
		t.stored = new Set();
		t.pdsCalls = [];
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(t.clock);

		const projections: ProjectionDeps = {
			db: t.database.db,
			tables: t.database.tables,
			now: () => t.clock.toISOString(),
			admit: admitCommunityWrites(t.database.tables),
		};

		t.writer = new CommunityWriter({
			credentials: fakeCredentials(),
			mirror: { db: t.database.db, tables: t.database.tables, projections },
		});

		t.bridges = createBridges();

		await t.database.db.insert(t.database.tables.communities).values({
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
			indexedAt: t.clock.toISOString(),
		});

		for (const [space, name] of [
			[GENERAL, "general"],
			[RANDOM, "random"],
			[VOICE, "voice"],
		] as const) {
			await applyChange(
				{ db: t.database.db, tables: t.database.tables, now: () => t.clock.toISOString() },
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
		await t.database.destroy();
	});
};
