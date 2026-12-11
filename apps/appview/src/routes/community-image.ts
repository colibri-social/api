import { InvalidRequestError } from "@atproto/xrpc-server";
import { sniffMimeType } from "@colibri-social/blobs";
import { CommunityCredentialError, has } from "@colibri-social/community";
import { COLLECTIONS, communitySpaces, SELF } from "@colibri-social/lexicons";
import { XrpcError } from "@colibri-social/space";
import { communityEvent } from "../announce.js";
import type { AppContext } from "../context.js";
import { ActorViews } from "../views/actor.js";
import type { CommunityView } from "../views/community.js";
import { CommunityViews } from "../views/community.js";
import { countMembers } from "./community.js";
import { forbidden, requireCommunity } from "./community-write-shared.js";
import { credentialsUnavailable } from "./failures.js";

export type CommunityImageKind = "picture" | "banner";

type ImageBlob = {
	$type: "blob";
	ref: { $link: string };
	mimeType: string;
	size: number;
};

const IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

const MAX_IMAGE_BYTES: Record<CommunityImageKind, number> = {
	picture: 5 * 1024 * 1024,
	banner: 10 * 1024 * 1024,
};

const COMMUNITY_IMAGE_KINDS: readonly CommunityImageKind[] = ["picture", "banner"];

const unsupportedImage = (mimeType: string) => {
	return new InvalidRequestError(
		`${mimeType} is not an accepted community image type`,
		"UnsupportedImage",
	);
};

const imageTooLarge = (kind: CommunityImageKind) => {
	return new InvalidRequestError(
		`a community ${kind} may not exceed ${MAX_IMAGE_BYTES[kind] / 1024 / 1024}MB`,
		"ImageTooLarge",
	);
};

const readCappedBytes = async (
	source: AsyncIterable<Uint8Array> | Uint8Array,
	kind: CommunityImageKind,
): Promise<Uint8Array> => {
	if (source instanceof Uint8Array) {
		if (source.byteLength > MAX_IMAGE_BYTES[kind]) throw imageTooLarge(kind);

		return source;
	}

	const chunks: Uint8Array[] = [];
	let total = 0;

	for await (const chunk of source) {
		total += chunk.byteLength;

		if (total > MAX_IMAGE_BYTES[kind]) throw imageTooLarge(kind);

		chunks.push(chunk);
	}

	const out = new Uint8Array(total);
	let offset = 0;

	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}

	return out;
};

const communityImageView = async (
	ctx: AppContext,
	community: string,
	callerDid: string,
	row: Awaited<ReturnType<typeof requireCommunity>>,
	next: { pictureCid?: string | null; bannerCid?: string | null },
): Promise<{ community: CommunityView }> => {
	const actors = new ActorViews(ctx);
	const communities = new CommunityViews(ctx, actors);
	const authz = await ctx.loader.authz(community, callerDid);
	const total = await countMembers(ctx, community);

	return {
		community: await communities.community({ ...row, ...next }, authz, total),
	};
};

const staleImageKind = (
	record: Record<string, unknown>,
	error: unknown,
	written: { ref: { $link: string } } | null,
): CommunityImageKind | null => {
	if (!(error instanceof XrpcError)) return null;

	const missing = error.missingBlob;

	if (!missing || missing === written?.ref.$link) return null;

	for (const kind of COMMUNITY_IMAGE_KINDS) {
		const image = record[kind] as { ref?: { $link?: string } } | undefined;

		if (image?.ref?.$link === missing) return kind;
	}

	return null;
};

const writeImageRecord = async (
	ctx: AppContext,
	community: string,
	row: Awaited<ReturnType<typeof requireCommunity>>,
	kind: CommunityImageKind,
	blob: ImageBlob | null,
): Promise<void> => {
	const spaces = communitySpaces(community);

	const existing = await ctx.writer.currentRecord(
		community,
		spaces.profile,
		COLLECTIONS.community,
		SELF,
	);

	const record: Record<string, unknown> = {
		...(existing ?? {}),
		$type: COLLECTIONS.community,
		name: row.name,
		managingApp: row.managingApp ?? ctx.config.APPVIEW_DID,
		...(row.description ? { description: row.description } : {}),
		...(row.migratedFrom ? { migratedFrom: row.migratedFrom } : {}),
	};

	if (blob) record[kind] = blob;
	else delete record[kind];

	const put = (value: Record<string, unknown>) => {
		return ctx.writer.put(community, {
			space: spaces.profile,
			collection: COLLECTIONS.community,
			rkey: SELF,
			record: value,
		});
	};

	try {
		await put(record).catch((error: unknown) => {
			const stale = staleImageKind(record, error, blob);

			if (!stale) throw error;

			delete record[stale];

			return put(record);
		});
	} catch (error) {
		if (error instanceof CommunityCredentialError) throw credentialsUnavailable(error);

		throw error;
	}
};

const writeCommunityImage = async (
	ctx: AppContext,
	callerDid: string,
	community: string,
	kind: CommunityImageKind,
	blob: ImageBlob | null,
): Promise<{ community: CommunityView }> => {
	await requireCommunity(ctx, community);

	const authz = await ctx.loader.authz(community, callerDid);

	if (!has(authz, "community.manage")) throw forbidden("community.manage");

	const spaces = communitySpaces(community);

	const target = {
		space: spaces.profile,
		collection: COLLECTIONS.community,
		rkey: SELF,
	};

	const row = await ctx.writer.withRecord(community, target, async () => {
		const current = await requireCommunity(ctx, community);

		await writeImageRecord(ctx, community, current, kind, blob);

		return current;
	});

	ctx.announce.toCommunity(community, communityEvent("update", community));

	const cid = blob ? blob.ref.$link : null;

	return communityImageView(ctx, community, callerDid, row, {
		[kind === "picture" ? "pictureCid" : "bannerCid"]: cid,
	});
};

export const handlePutCommunityImage = async (
	ctx: AppContext,
	callerDid: string,
	params: { community: string; kind: CommunityImageKind },
	body: AsyncIterable<Uint8Array> | Uint8Array,
): Promise<{ community: CommunityView }> => {
	await requireCommunity(ctx, params.community);

	const authz = await ctx.loader.authz(params.community, callerDid);

	if (!has(authz, "community.manage")) throw forbidden("community.manage");

	const bytes = await readCappedBytes(body, params.kind);

	if (bytes.byteLength === 0) throw unsupportedImage("an empty body");

	let mimeType: string;

	try {
		mimeType = await sniffMimeType(bytes);
	} catch {
		throw unsupportedImage("the supplied bytes");
	}

	if (!IMAGE_MIME_TYPES.has(mimeType)) throw unsupportedImage(mimeType);

	let blob: Awaited<ReturnType<typeof ctx.writer.uploadBlob>>;

	try {
		blob = await ctx.writer.uploadBlob(params.community, bytes, mimeType);
	} catch (error) {
		if (error instanceof CommunityCredentialError) throw credentialsUnavailable(error);

		throw error;
	}

	return writeCommunityImage(ctx, callerDid, params.community, params.kind, blob);
};

export const handleDeleteCommunityImage = async (
	ctx: AppContext,
	callerDid: string,
	params: { community: string; kind: CommunityImageKind },
): Promise<{ community: CommunityView }> => {
	return writeCommunityImage(ctx, callerDid, params.community, params.kind, null);
};
