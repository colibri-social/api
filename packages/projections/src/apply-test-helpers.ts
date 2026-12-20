import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { channelSpace, communitySpaces, threadSpace } from "@colibri-social/lexicons";
import type { SpaceChange } from "./apply.js";
import type { AuthzChange, ProjectionDeps, RecordRef } from "./context.js";

export const COMMUNITY = "did:plc:2hnjxkqm6bpuvvpjbztkxxxx";
export const MEMBER = "did:plc:7fkdlwjqmzcuvvpjbztkyyyy";
export const OUTSIDER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
export const SPACES = communitySpaces(COMMUNITY);

export const TEXT_CHANNEL = channelSpace(
	COMMUNITY,
	"social.colibri.beta.channel.text",
	"3lkchannel1",
);

export const THREAD = threadSpace(COMMUNITY, "3lkthread1");
export const NOW = "2026-08-23T00:00:00.000Z";
export const EMOJI_URI = `at://${MEMBER}/social.colibri.beta.emoji/3lkemoji1`;
export const PICTURE_CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiibsojllbf5xhqzy6a";

export const jsonBlob = (cid: string, mimeType = "image/png") => {
	return {
		$type: "blob",
		ref: { $link: cid },
		mimeType,
		size: 1234,
	};
};

export let database: TestDatabase;
export let deps: ProjectionDeps;
export let skipped: Array<{ ref: RecordRef; reason: string }>;
export let authzChanges: AuthzChange[];

export const put = (
	space: string,
	author: string,
	collection: string,
	rkey: string,
	value: Record<string, unknown>,
): SpaceChange => {
	return {
		space,
		author,
		puts: [{ collection, rkey, cid: "bafytest", value }],
		deletes: [],
	};
};

export const openProjectionFixture = async () => {
	database = await openTestDatabase();
	skipped = [];
	authzChanges = [];

	deps = {
		db: database.db,
		tables: database.tables,
		now: () => NOW,
		onSkipped: (ref, reason) => skipped.push({ ref, reason }),
		onAuthzChanged: (change) => authzChanges.push(change),
	};
};

export const closeProjectionFixture = async () => {
	await database.destroy();
};
