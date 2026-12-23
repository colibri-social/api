import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
	BlobNotFoundError,
	BlobRejectedError,
	isDownloadMimeType,
	isVariant,
	type Variant,
} from "@colibri-social/blobs";
import { decideSpaceAccess } from "@colibri-social/community";
import { ServiceAuthError } from "@colibri-social/identity";
import { blobCid, SPACE_TYPES } from "@colibri-social/lexicons";
import { movedInto } from "@colibri-social/projections";
import { tryParseSpaceRef } from "@colibri-social/space";
import { and, eq, inArray } from "drizzle-orm";
import type { Request, Response, Router } from "express";
import type { AppContext } from "../context.js";
import { labelReads } from "../label-reads.js";
import { verifyMediaGrant } from "../media-token.js";
import { asyncHandler } from "./async-handler.js";

const asString = (value: unknown): string | undefined => {
	return typeof value === "string" && value.length > 0 ? value : undefined;
};

const asVariant = (value: unknown): Variant | undefined => {
	const name = asString(value);

	return name && isVariant(name) ? name : undefined;
};

const bearerToken = (value: string | string[] | undefined): string | null => {
	if (!value || Array.isArray(value)) return null;

	return value.startsWith("Bearer ") ? value.slice("Bearer ".length) : null;
};

type RawAttachment = { blob?: unknown };

const carriesBlob = (attachments: unknown, cid: string): boolean => {
	return ((attachments as RawAttachment[] | null) ?? []).some(
		(attachment) => blobCid(attachment.blob) === cid,
	);
};

const movedSourceFor = async (
	ctx: AppContext,
	did: string,
	cid: string,
	destination: string,
): Promise<string | undefined> => {
	const parsed = tryParseSpaceRef(destination);

	if (!parsed) return undefined;

	const community = await ctx.loader.community(parsed.authority);
	const sources = [...new Set([...(community?.labelers ?? []), parsed.authority])];

	const moved = (await movedInto(labelReads(ctx), parsed.uri, sources)).filter(
		(entry) => entry.author === did,
	);

	if (moved.length === 0) return undefined;

	const table = ctx.database.tables.messages;

	const rows = await ctx.database.db
		.select({
			space: table.space,
			rkey: table.rkey,
			attachments: table.attachments,
			forward: table.forward,
		})
		.from(table)
		.where(
			and(
				eq(table.author, did),
				inArray(table.space, [...new Set(moved.map((entry) => entry.source))]),
				inArray(table.rkey, [...new Set(moved.map((entry) => entry.rkey))]),
			),
		);

	const wanted = new Set(moved.map((entry) => `${entry.source} ${entry.rkey}`));

	const holder = rows.find(
		(row) =>
			wanted.has(`${row.space} ${row.rkey}`) &&
			(carriesBlob(row.attachments, cid) ||
				carriesBlob((row.forward as { attachments?: unknown } | null)?.attachments, cid)),
	);

	return holder?.space;
};

type SpaceViewer =
	{ authorized: true } | { authorized: false; status: 401 | 403; error: string; message: string };

const forbid = (message: string): SpaceViewer => {
	return {
		authorized: false,
		status: 403,
		error: "Forbidden",
		message,
	};
};

const unauthenticated = (message: string): SpaceViewer => {
	return {
		authorized: false,
		status: 401,
		error: "AuthRequired",
		message,
	};
};

const rejectionCode = (error: BlobRejectedError): string => {
	if (error.reason === "cidMismatch") return "BlobCidMismatch";
	if (error.reason === "tooLarge") return "BlobTooLarge";

	return "BlobMimeNotAllowed";
};

const isClientDisconnect = (error: unknown): boolean => {
	return (error as { code?: unknown } | null)?.code === "ERR_STREAM_PREMATURE_CLOSE";
};

const streamBlob = async (
	ctx: AppContext,
	res: Response,
	stream: AsyncIterable<Uint8Array>,
	blob: { did: string; cid: string; space: string | undefined },
): Promise<void> => {
	try {
		await pipeline(Readable.from(stream, { objectMode: false }), res);
	} catch (error) {
		res.destroy();

		if (isClientDisconnect(error)) return;

		const code =
			error instanceof BlobRejectedError ? rejectionCode(error) : "BlobStreamInterrupted";

		ctx.log.warn({ code, ...blob, error }, "blob.streamAborted");
	}
};

export const mountBlobRoutes = (ctx: AppContext, app: Router): void => {
	const viewerForSpace = async (
		req: Request,
		did: string,
		cid: string,
		space: string,
	): Promise<SpaceViewer> => {
		const parsed = tryParseSpaceRef(space);

		if (!parsed) return forbid("that is not a space reference");

		const signature = asString(req.query.sig);
		const expiresAt = Number(asString(req.query.exp));
		const now = Math.floor(Date.now() / 1000);

		let viewer: string | null = null;

		if (signature) {
			const candidate = typeof req.query.viewer === "string" ? req.query.viewer : null;

			if (candidate === null) {
				return unauthenticated("this media link is missing its viewer");
			}

			if (
				!verifyMediaGrant(
					ctx.config.SIGNING_KEY,
					{ did, cid, space: parsed.uri, viewer: candidate },
					expiresAt,
					signature,
					now,
				)
			) {
				return unauthenticated("this media link is invalid or has expired");
			}

			if (parsed.spaceType === SPACE_TYPES.communityProfile) {
				return { authorized: true };
			}

			if (candidate === "") {
				return forbid("an anonymous media link only covers a community profile");
			}

			viewer = candidate;
		} else {
			const token = bearerToken(req.headers.authorization);

			if (!token) {
				return unauthenticated("a blob in a permissioned space needs service auth or a media link");
			}

			try {
				const caller = await ctx.serviceAuth.verify(token, "social.colibri.beta.blob.get");

				viewer = caller.did;
			} catch (error) {
				if (error instanceof ServiceAuthError && error.failure === "blockedHost") {
					return forbid(error.message);
				}

				return unauthenticated(
					error instanceof Error ? error.message : "service auth could not be verified",
				);
			}
		}

		const authz = await ctx.loader.authz(parsed.authority, viewer);
		const { channel, thread } = await ctx.loader.spaceStates(parsed.uri, parsed.spaceType);

		const decision = decideSpaceAccess({
			spaceType: parsed.spaceType,
			authz,
			visibility: { profileIsPublic: false },
			channel,
			thread,
		});

		if (!decision.authorized && !(await ctx.bridges.mayRead(viewer, parsed.uri))) {
			return forbid(decision.reason);
		}

		return { authorized: true };
	};

	app.get(
		"/xrpc/social.colibri.beta.blob.get",
		asyncHandler(ctx, "blob.get.failed", async (req: Request, res: Response) => {
			res.setHeader("access-control-allow-origin", "*");
			res.setHeader("access-control-expose-headers", "accept-ranges, content-range");

			const did = asString(req.query.did);
			const cid = asString(req.query.cid);

			if (!did || !cid) {
				res.status(400).json({ error: "InvalidRequest", message: "did and cid are required" });

				return;
			}

			const space = asString(req.query.space);
			const variant = asVariant(req.query.variant);
			const range = asString(req.headers.range);

			if (space) {
				const outcome = await viewerForSpace(req, did, cid, space);

				if (!outcome.authorized) {
					res.status(outcome.status).json({ error: outcome.error, message: outcome.message });

					return;
				}
			}

			const fetchBlob = (from: string | undefined) => {
				return ctx.blobs.fetch({
					did,
					cid,
					...(from ? { space: from } : {}),
					...(variant ? { variant } : {}),
					...(range ? { range } : {}),
				});
			};

			try {
				const blob = await (async () => {
					try {
						return await fetchBlob(space);
					} catch (error) {
						if (!(error instanceof BlobNotFoundError) || !space) throw error;

						const holder = await movedSourceFor(ctx, did, cid, space);

						if (!holder) throw error;

						return await fetchBlob(holder);
					}
				})();

				if (blob.status === "rangeNotSatisfiable") {
					res.setHeader("content-range", `bytes */${blob.totalSize}`);
					res.status(416).end();

					return;
				}

				res.setHeader("content-type", blob.mimeType);
				res.setHeader("accept-ranges", "bytes");
				res.setHeader("etag", `"${cid}"`);

				res.setHeader(
					"cache-control",
					space ? "private, max-age=31536000, immutable" : "public, max-age=31536000, immutable",
				);

				if (space) res.setHeader("vary", "authorization");

				const filename = asString(req.query.filename);
				const download = isDownloadMimeType(blob.mimeType);

				if (filename || download) {
					res.setHeader(
						"content-disposition",
						filename ? `attachment; filename="${encodeURIComponent(filename)}"` : "attachment",
					);
				}

				if (download) {
					res.setHeader("x-content-type-options", "nosniff");
					res.setHeader("content-security-policy", "sandbox; default-src 'none'");
				}

				if (blob.range) {
					res.setHeader(
						"content-range",
						`bytes ${blob.range.start}-${blob.range.end}/${blob.totalSize ?? "*"}`,
					);

					res.status(206);
				}

				if (blob.status === "stream") {
					if (blob.length !== null) res.setHeader("content-length", String(blob.length));

					await streamBlob(ctx, res, blob.stream, { did, cid, space });

					return;
				}

				res.setHeader("content-length", String(blob.bytes.byteLength));
				res.end(Buffer.from(blob.bytes));
			} catch (error) {
				if (error instanceof BlobNotFoundError) {
					ctx.log.info({ code: "BlobNotFound", did, cid, space }, "blob.notFound");
					res.status(404).json({ error: "BlobNotFound", message: error.message });

					return;
				}

				if (error instanceof BlobRejectedError) {
					const status = error.reason === "cidMismatch" ? 502 : 400;

					ctx.log.warn({ code: rejectionCode(error), did, cid, space, status }, "blob.rejected");
					res.status(status).json({ error: "InvalidRequest", message: error.message });

					return;
				}

				ctx.log.warn({ code: "BlobUpstreamFailure", did, cid, error }, "blob.failed");
				res.status(502).json({ error: "UpstreamFailure", message: "could not serve this blob" });
			}
		}),
	);
};
