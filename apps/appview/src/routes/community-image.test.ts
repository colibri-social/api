import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { CommunityLoader, CommunityWriter } from "@colibri-social/community";
import { COLLECTIONS, communitySpaces, SELF } from "@colibri-social/lexicons";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { silentAnnouncer } from "../announce.js";
import type { AppContext } from "../context.js";
import { ActorViews } from "../views/actor.js";
import { CommunityViews } from "../views/community.js";
import { handleDeleteCommunityImage, handlePutCommunityImage } from "./community-image.js";
import { handleUpdateCommunity } from "./community-write.js";

const NOW = "2026-08-23T00:00:00.000Z";
const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
const OWNER = "did:plc:ownerxxxxxxxxxxxxxxxxxxxxxxxxx";
const MEMBER = "did:plc:memberxxxxxxxxxxxxxxxxxxxxxxx";

const PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
	0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
	0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
	0x42, 0x60, 0x82,
]);

const UPLOADED_CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiibsojllbf5xhqzy6a";

let database: TestDatabase;
let ctx: AppContext;
let writes: { record: Record<string, unknown> }[];
let uploads: { bytes: Uint8Array; mimeType: string }[];

const spaces = communitySpaces(COMMUNITY);

const setRecord = async (value: Record<string, unknown>) => {
	await database.db
		.insert(database.tables.records)
		.values({
			space: spaces.profile,
			author: COMMUNITY,
			collection: COLLECTIONS.community,
			rkey: SELF,
			cid: "bafyreicommunity",
			value,
			indexedAt: NOW,
		})
		.onConflictDoUpdate({
			target: [
				database.tables.records.space,
				database.tables.records.author,
				database.tables.records.collection,
				database.tables.records.rkey,
			],
			set: { value },
		});
};

beforeEach(async () => {
	database = await openTestDatabase();
	writes = [];
	uploads = [];

	await database.db.insert(database.tables.communities).values({
		did: COMMUNITY,
		handle: null,
		name: "Test Community",
		description: "a place",
		pictureCid: null,
		bannerCid: null,
		requiresApproval: false,
		linkEmbeds: true,
		labelers: [],
		migratedFrom: null,
		profileSpace: spaces.profile,
		configSpace: spaces.configuration,
		membersSpace: spaces.members,
		moderationSpace: spaces.moderation,
		indexedAt: NOW,
	});

	await database.db.insert(database.tables.roles).values({
		community: COMMUNITY,
		rkey: "3lkowner000000",
		name: "Owner",
		position: 100,
		permissions: ["community.manage"],
		channelOverrides: [],
		protected: true,
	});

	await database.db.insert(database.tables.members).values([
		{ community: COMMUNITY, did: OWNER, roles: ["3lkowner000000"], joinedAt: NOW },
		{ community: COMMUNITY, did: MEMBER, roles: [], joinedAt: NOW },
	]);

	const loader = new CommunityLoader({ db: database.db, tables: database.tables });

	ctx = {
		announce: silentAnnouncer,
		config: {
			PUBLIC_URL: "https://appview.test",
			APPVIEW_DID: "did:web:appview.test",
			SIGNING_KEY: "abcdef0123456789",
		},
		database,
		loader,
		identity: {
			resolveDid: async () => {
				throw new Error("no identity in tests");
			},
			resolveVerifiedHandle: async () => {
				throw new Error("no identity in tests");
			},
			resolveVerifiedHandles: async () => {
				throw new Error("no identity in tests");
			},
		},
		writer: {
			withRecord: (_community: string, _record: unknown, work: () => Promise<unknown>) => {
				return work();
			},
			currentRecord: async () => {
				const [row] = await database.db
					.select({ value: database.tables.records.value })
					.from(database.tables.records);

				return row?.value ?? null;
			},
			uploadBlob: async (_community: string, bytes: Uint8Array, mimeType: string) => {
				uploads.push({ bytes, mimeType });

				return {
					$type: "blob" as const,
					ref: { $link: "bafkreiuploadedblob" },
					mimeType,
					size: bytes.byteLength,
				};
			},
			put: async (_community: string, write: { record: Record<string, unknown> }) => {
				writes.push({ record: write.record });
				await setRecord(write.record);

				return { uri: "at://x", rkey: SELF };
			},
		},
	} as unknown as AppContext;
});

const useRealWriter = () => {
	const pds = {
		uploadBlob: async (_session: unknown, bytes: Uint8Array, mimeType: string) => {
			uploads.push({ bytes, mimeType });

			return {
				blob: {
					$type: "blob" as const,
					ref: { $link: UPLOADED_CID },
					mimeType,
					size: bytes.byteLength,
				},
			};
		},
		putRecord: async (_session: unknown, write: { record: Record<string, unknown> }) => {
			writes.push({ record: write.record });

			return { uri: "at://x", cid: "bafyreirecord" };
		},
		deleteRecord: async () => {},
	};

	ctx = {
		...ctx,
		writer: new CommunityWriter({
			credentials: {
				connect: async () => ({ pds, session: {} }),
			} as never,
			mirror: {
				db: database.db,
				tables: database.tables,
				projections: {
					db: database.db,
					tables: database.tables,
					now: () => NOW,
				},
			},
		}),
	} as AppContext;
};

const communityRow = async () => {
	const [row] = await database.db
		.select()
		.from(database.tables.communities)
		.where(eq(database.tables.communities.did, COMMUNITY));

	return row;
};

afterEach(async () => {
	await database.destroy();
});

describe("community images", () => {
	it("uploads the bytes as the community and references the blob on the record", async () => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });

		const result = await handlePutCommunityImage(
			ctx,
			OWNER,
			{ community: COMMUNITY, kind: "picture" },
			PNG,
		);

		expect(uploads).toHaveLength(1);
		expect(uploads[0]?.mimeType).toBe("image/png");

		expect(writes.at(-1)?.record.picture).toMatchObject({
			$type: "blob",
			ref: { $link: "bafkreiuploadedblob" },
			mimeType: "image/png",
		});

		const picture = new URL(result.community.picture ?? "");

		expect(picture.searchParams.get("cid")).toBe("bafkreiuploadedblob");
		expect(picture.searchParams.get("variant")).toBe("avatar");
		expect(picture.searchParams.get("space")).toBe(communitySpaces(COMMUNITY).profile);
		expect(picture.searchParams.get("viewer")).toBe(OWNER);
		expect(picture.searchParams.get("sig")).toBeTruthy();
	});

	it("refuses a member without community.manage", async () => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });

		await expect(
			handlePutCommunityImage(ctx, MEMBER, { community: COMMUNITY, kind: "picture" }, PNG),
		).rejects.toThrow(/community\.manage/);

		expect(uploads).toHaveLength(0);
	});

	it("refuses bytes that are not an accepted image", async () => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });

		const notAnImage = new TextEncoder().encode("this is definitely not a png");

		await expect(
			handlePutCommunityImage(ctx, OWNER, { community: COMMUNITY, kind: "banner" }, notAnImage),
		).rejects.toThrow(/UnsupportedImage|not an accepted/);

		expect(uploads).toHaveLength(0);
	});

	const pngOfSize = (bytes: number) => {
		const image = new Uint8Array(bytes);

		image.set(PNG, 0);

		return image;
	};

	it.each([
		["picture", 5 * 1024 * 1024],
		["banner", 10 * 1024 * 1024],
	] as const)("refuses a %s over its size cap", async (kind, cap) => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });

		await expect(
			handlePutCommunityImage(ctx, OWNER, { community: COMMUNITY, kind }, pngOfSize(cap + 1)),
		).rejects.toMatchObject({ customErrorName: "ImageTooLarge" });

		expect(uploads).toHaveLength(0);
	});

	it.each([
		["picture", 5 * 1024 * 1024],
		["banner", 10 * 1024 * 1024],
	] as const)("accepts a %s at its size cap", async (kind, cap) => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });

		await handlePutCommunityImage(ctx, OWNER, { community: COMMUNITY, kind }, pngOfSize(cap));

		expect(uploads[0]?.bytes.byteLength).toBe(cap);
	});

	it("accepts a streamed body and caps it while streaming", async () => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });

		const stream = (async function* () {
			yield PNG.slice(0, 20);
			yield PNG.slice(20);
		})();

		await handlePutCommunityImage(ctx, OWNER, { community: COMMUNITY, kind: "banner" }, stream);
		expect(uploads[0]?.bytes.byteLength).toBe(PNG.byteLength);
	});

	it("clears an image, and clearing one that was never set still succeeds", async () => {
		await setRecord({
			$type: COLLECTIONS.community,
			name: "Test Community",
			picture: { $type: "blob", ref: { $link: "bafkreiold" }, mimeType: "image/png", size: 10 },
		});

		const cleared = await handleDeleteCommunityImage(ctx, OWNER, {
			community: COMMUNITY,
			kind: "picture",
		});

		expect(writes.at(-1)?.record.picture).toBeUndefined();
		expect(cleared.community.picture).toBeUndefined();

		const again = await handleDeleteCommunityImage(ctx, OWNER, {
			community: COMMUNITY,
			kind: "banner",
		});

		expect(again.community.banner).toBeUndefined();
	});

	it("keeps the picture and banner when the community is renamed", async () => {
		const picture = {
			$type: "blob",
			ref: { $link: "bafkreipicture" },
			mimeType: "image/png",
			size: 10,
		};

		const banner = {
			$type: "blob",
			ref: { $link: "bafkreibanner" },
			mimeType: "image/png",
			size: 20,
		};

		await setRecord({ $type: COLLECTIONS.community, name: "Test Community", picture, banner });

		const communities = new CommunityViews(ctx, new ActorViews(ctx));

		await handleUpdateCommunity(ctx, communities, OWNER, {
			community: COMMUNITY,
			name: "Renamed",
		});

		const record = writes.filter((w) => w.record.$type === COLLECTIONS.community).at(-1)?.record;

		expect(record?.name).toBe("Renamed");
		expect(record?.picture).toEqual(picture);
		expect(record?.banner).toEqual(banner);
	});
});

describe("community images, projected through the real writer", () => {
	beforeEach(() => {
		useRealWriter();
	});

	it("lands the uploaded cid on the community row, not only on the response view", async () => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });

		const result = await handlePutCommunityImage(
			ctx,
			OWNER,
			{ community: COMMUNITY, kind: "picture" },
			PNG,
		);

		expect(result.community.picture).toContain(`cid=${UPLOADED_CID}`);
		expect((await communityRow())?.pictureCid).toBe(UPLOADED_CID);
	});

	it("keeps the cid on the row when the community is renamed afterwards", async () => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });
		await handlePutCommunityImage(ctx, OWNER, { community: COMMUNITY, kind: "picture" }, PNG);

		const communities = new CommunityViews(ctx, new ActorViews(ctx));

		await handleUpdateCommunity(ctx, communities, OWNER, {
			community: COMMUNITY,
			name: "Renamed",
		});

		const row = await communityRow();

		expect(row?.name).toBe("Renamed");
		expect(row?.pictureCid).toBe(UPLOADED_CID);
	});

	it("clears the cid from the row when the image is deleted", async () => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });
		await handlePutCommunityImage(ctx, OWNER, { community: COMMUNITY, kind: "banner" }, PNG);
		expect((await communityRow())?.bannerCid).toBe(UPLOADED_CID);

		await handleDeleteCommunityImage(ctx, OWNER, { community: COMMUNITY, kind: "banner" });
		expect((await communityRow())?.bannerCid).toBeNull();
	});
});

describe("concurrent image writes", () => {
	const cids = [UPLOADED_CID, "bafkreibx77wq7gftkz3ewpoh2pklap6ykmnwdl4soup4khlfjoybdswd2q"];

	beforeEach(() => {
		let uploaded = 0;

		const pds = {
			uploadBlob: async (_session: unknown, bytes: Uint8Array, mimeType: string) => {
				const cid = cids[uploaded % cids.length];

				uploaded += 1;

				return {
					blob: {
						$type: "blob" as const,
						ref: { $link: cid },
						mimeType,
						size: bytes.byteLength,
					},
				};
			},
			putRecord: async (_session: unknown, write: { record: Record<string, unknown> }) => {
				await new Promise((resolve) => setTimeout(resolve, 10));
				writes.push({ record: write.record });

				return { uri: "at://x", cid: `bafyreirecord${writes.length}` };
			},
		};

		ctx = {
			...ctx,
			writer: new CommunityWriter({
				credentials: {
					connect: async () => ({ pds, session: {} }),
				} as never,
				mirror: {
					db: database.db,
					tables: database.tables,
					projections: {
						db: database.db,
						tables: database.tables,
						now: () => NOW,
					},
				},
			}),
		} as AppContext;
	});

	it("keeps both images when the picture and banner are saved at the same time", async () => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });

		await Promise.all([
			handlePutCommunityImage(ctx, OWNER, { community: COMMUNITY, kind: "picture" }, PNG),
			handlePutCommunityImage(ctx, OWNER, { community: COMMUNITY, kind: "banner" }, PNG),
		]);

		const record = writes.at(-1)?.record;
		const row = await communityRow();

		expect(record?.picture).toBeDefined();
		expect(record?.banner).toBeDefined();
		expect(new Set([row?.pictureCid, row?.bannerCid])).toEqual(new Set(cids));
	});

	it("keeps a new image when a rename is saved at the same time", async () => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });

		const communities = new CommunityViews(ctx, new ActorViews(ctx));

		await Promise.all([
			handlePutCommunityImage(ctx, OWNER, { community: COMMUNITY, kind: "banner" }, PNG),
			handleUpdateCommunity(ctx, communities, OWNER, {
				community: COMMUNITY,
				name: "Renamed",
			}),
		]);

		const record = writes.filter((w) => w.record.$type === COLLECTIONS.community).at(-1)?.record;

		expect(record?.name).toBe("Renamed");
		expect(record?.banner).toBeDefined();
	});
});

describe("the name colour override, projected through the real writer", () => {
	beforeEach(() => {
		useRealWriter();
	});

	it("writes the override to the settings record, the row and the view, and clears it again", async () => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });

		const communities = new CommunityViews(ctx, new ActorViews(ctx));

		const on = await handleUpdateCommunity(ctx, communities, OWNER, {
			community: COMMUNITY,
			overrideUserNameColors: true,
		});

		const settingsOn = writes
			.filter((w) => w.record.$type === COLLECTIONS.communitySettings)
			.at(-1)?.record;

		expect(settingsOn?.overrideUserNameColors).toBe(true);
		expect((await communityRow())?.overrideUserNameColors).toBe(true);
		expect(on.community.overrideUserNameColors).toBe(true);

		const renamed = await handleUpdateCommunity(ctx, communities, OWNER, {
			community: COMMUNITY,
			name: "Renamed",
		});

		expect(renamed.community.overrideUserNameColors).toBe(true);
		expect((await communityRow())?.overrideUserNameColors).toBe(true);

		const off = await handleUpdateCommunity(ctx, communities, OWNER, {
			community: COMMUNITY,
			overrideUserNameColors: false,
		});

		const settingsOff = writes
			.filter((w) => w.record.$type === COLLECTIONS.communitySettings)
			.at(-1)?.record;

		expect(settingsOff).not.toHaveProperty("overrideUserNameColors");
		expect((await communityRow())?.overrideUserNameColors).toBe(false);
		expect(off.community.overrideUserNameColors).toBe(false);
	});
});

describe("the owner badge setting, projected through the real writer", () => {
	beforeEach(() => {
		useRealWriter();
	});

	it("writes hideOwnerBadge to the settings record, the row and the view, and clears it again", async () => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });

		const communities = new CommunityViews(ctx, new ActorViews(ctx));

		const latestSettings = () => {
			return writes.filter((w) => w.record.$type === COLLECTIONS.communitySettings).at(-1)?.record;
		};

		const on = await handleUpdateCommunity(ctx, communities, OWNER, {
			community: COMMUNITY,
			hideOwnerBadge: true,
		});

		expect(latestSettings()?.hideOwnerBadge).toBe(true);
		expect((await communityRow())?.hideOwnerBadge).toBe(true);
		expect(on.community.hideOwnerBadge).toBe(true);

		const recoloured = await handleUpdateCommunity(ctx, communities, OWNER, {
			community: COMMUNITY,
			overrideUserNameColors: true,
		});

		expect(latestSettings()?.hideOwnerBadge).toBe(true);
		expect(recoloured.community.hideOwnerBadge).toBe(true);

		const off = await handleUpdateCommunity(ctx, communities, OWNER, {
			community: COMMUNITY,
			hideOwnerBadge: false,
		});

		expect(latestSettings()).not.toHaveProperty("hideOwnerBadge");
		expect((await communityRow())?.hideOwnerBadge).toBe(false);
		expect(off.community.hideOwnerBadge).toBe(false);
	});
});

describe("the handle chip setting, projected through the real writer", () => {
	beforeEach(() => {
		useRealWriter();
	});

	it("writes handleChip to the settings record, the row and the view, and clears it again", async () => {
		await setRecord({ $type: COLLECTIONS.community, name: "Test Community" });

		const communities = new CommunityViews(ctx, new ActorViews(ctx));

		const latestSettings = () => {
			return writes.filter((w) => w.record.$type === COLLECTIONS.communitySettings).at(-1)?.record;
		};

		const host = await handleUpdateCommunity(ctx, communities, OWNER, {
			community: COMMUNITY,
			handleChip: "host",
		});

		expect(latestSettings()?.handleChip).toBe("host");
		expect((await communityRow())?.handleChip).toBe("host");
		expect(host.community.handleChip).toBe("host");

		const renamed = await handleUpdateCommunity(ctx, communities, OWNER, {
			community: COMMUNITY,
			name: "Renamed",
		});

		expect(latestSettings()?.handleChip).toBe("host");
		expect(renamed.community.handleChip).toBe("host");

		const hidden = await handleUpdateCommunity(ctx, communities, OWNER, {
			community: COMMUNITY,
			handleChip: "none",
		});

		expect(latestSettings()?.handleChip).toBe("none");
		expect(hidden.community.handleChip).toBe("none");

		const owner = await handleUpdateCommunity(ctx, communities, OWNER, {
			community: COMMUNITY,
			handleChip: "owner",
		});

		expect(latestSettings()).not.toHaveProperty("handleChip");
		expect((await communityRow())?.handleChip).toBe("owner");
		expect(owner.community).not.toHaveProperty("handleChip");
	});
});
