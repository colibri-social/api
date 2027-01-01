import { pipeline } from "node:stream/promises";
import {
	baseContentType,
	guardedStream,
	isEmbedError,
	LINKED_IMAGE_TYPES,
} from "@colibri-social/embeds";
import type { Request, Response, Router } from "express";
import type { AppContext } from "../context.js";
import { type EmbedMediaKind, verifyEmbedToken } from "../embed-token.js";
import { asyncHandler } from "./async-handler.js";

const IMAGE_TYPES = new Set<string>(LINKED_IMAGE_TYPES);

const SVG_TYPE = "image/svg+xml";

const SVG_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);

const MAX_IMAGE_BYTES = 75 * 1024 * 1024;
const MAX_VIDEO_BYTES = 16 * 1024 * 1024;
const CACHE_CONTROL = "public, max-age=900, immutable";

type ServedLength = { length?: number; contentRange?: string };

const CONTENT_RANGE = /^bytes (\d+)-(\d+)\/(\d+|\*)$/;

const servedLength = (headers: Record<string, string>, cap: number): ServedLength => {
	const declared = Number(headers["content-length"] ?? Number.NaN);
	const length = Number.isSafeInteger(declared) ? Math.min(declared, cap) : undefined;
	const range = CONTENT_RANGE.exec(headers["content-range"] ?? "");

	if (!range) return { length, contentRange: headers["content-range"] };

	const start = Number(range[1]);
	const end = Math.min(Number(range[2]), start + cap - 1);

	return { length: end - start + 1, contentRange: `bytes ${start}-${end}/${range[3]}` };
};

const asString = (value: unknown): string | undefined => {
	return typeof value === "string" && value.length > 0 ? value : undefined;
};

const hostOf = (target: string): string | null => {
	return URL.canParse(target) ? new URL(target).host : null;
};

const fail = (res: Response, status: number, error: string, message: string): void => {
	res.status(status).json({ error, message });
};

export const mountEmbedMediaRoutes = (
	ctx: AppContext,
	app: Router,
	openStream: typeof guardedStream = guardedStream,
): void => {
	const serve = async (kind: EmbedMediaKind, req: Request, res: Response): Promise<void> => {
		const target = asString(req.query.url);
		const signature = asString(req.query.sig);
		const expiresAt = Number(asString(req.query.exp));

		if (!target || !signature || !Number.isFinite(expiresAt)) {
			fail(res, 400, "InvalidRequest", "url, exp and sig are all required");

			return;
		}

		const now = Math.floor(Date.now() / 1000);

		if (!verifyEmbedToken(ctx.config.SIGNING_KEY, kind, target, expiresAt, signature, now)) {
			fail(res, 403, "Forbidden", "this link is not valid for this appview");

			return;
		}

		const range = req.headers.range;
		const allowed = kind === "image" ? IMAGE_TYPES : VIDEO_TYPES;
		const cap = kind === "image" ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;

		let upstream: Awaited<ReturnType<typeof guardedStream>>;

		try {
			upstream = await openStream(target, {
				maxResponseBytes: cap,
				onTruncated: () => {
					if (upstream.statusCode === 206) return;

					ctx.log.warn({ kind, host: hostOf(target), cap }, "embed.overCap");
				},
				headers: {
					accept: kind === "image" ? "image/*" : "video/*",
					...(typeof range === "string" ? { range } : {}),
				},
			});
		} catch (error) {
			const reason = isEmbedError(error) ? error.reason : "could not be fetched";

			ctx.log.warn({ kind, host: hostOf(target), reason }, "embed.fetchFailed");
			fail(res, 502, "NotFetchable", reason);

			return;
		}

		if (upstream.statusCode >= 400) {
			upstream.discard();

			ctx.log.warn(
				{ kind, host: hostOf(target), status: upstream.statusCode },
				"embed.originRefused",
			);

			fail(res, 502, "NotFetchable", `the origin answered ${upstream.statusCode}`);

			return;
		}

		const mimeType = baseContentType(upstream.headers["content-type"]);

		if (!allowed.has(mimeType)) {
			upstream.discard();

			fail(res, 415, "UnsupportedImage", `the origin served ${mimeType || "no content type"}`);

			return;
		}

		const { length, contentRange } = servedLength(upstream.headers, cap);

		res.status(upstream.statusCode === 206 ? 206 : 200);
		res.setHeader("content-type", mimeType);
		res.setHeader("cache-control", CACHE_CONTROL);
		res.setHeader("accept-ranges", "bytes");
		res.setHeader("x-content-type-options", "nosniff");

		if (length !== undefined) res.setHeader("content-length", String(length));
		if (mimeType === SVG_TYPE) res.setHeader("content-security-policy", SVG_POLICY);
		if (contentRange) res.setHeader("content-range", contentRange);

		if (req.method === "HEAD") {
			upstream.discard();
			res.end();

			return;
		}

		res.once("close", upstream.discard);

		try {
			await pipeline(upstream.chunks(), res);
		} catch (error) {
			if (req.destroyed && !res.writableFinished) return;

			ctx.log.warn({ kind, host: hostOf(target), err: error }, "embed.streamFailed");
			res.destroy();
		}
	};

	app.get(
		"/xrpc/social.colibri.beta.embed.getImage",
		asyncHandler(ctx, "embed.getImage.failed", (req, res) => serve("image", req, res)),
	);

	app.get(
		"/xrpc/social.colibri.beta.embed.getVideo",
		asyncHandler(ctx, "embed.getVideo.failed", (req, res) => serve("video", req, res)),
	);
};
