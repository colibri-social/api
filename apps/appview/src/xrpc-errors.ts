import { InvalidRequestError, ResponseType, XRPCError } from "@atproto/xrpc-server";
import { XrpcError } from "@colibri-social/space";
import type { ErrorRequestHandler } from "express";
import type { Logger } from "./logger.js";
import { isClientAbort, reportFailure } from "./sentry.js";

const UPSTREAM_RATE_LIMITED =
	"This Space's host is handling too many requests. Try again in a few minutes.";

export class RetryLaterError extends XRPCError {
	constructor(
		errorMessage: string,
		customErrorName: string | undefined,
		readonly retryAfterSeconds: number | null,
	) {
		super(ResponseType.RateLimitExceeded, errorMessage, customErrorName);
	}
}

const UPSTREAM_TIMED_OUT = "This Space's host didn't answer in time. Try again in a moment.";

const asUpstreamTimeout = (error: unknown): XRPCError | null => {
	if (!(error instanceof XrpcError)) return null;
	if (error.status !== 504 || error.code !== "UpstreamTimeout") return null;

	return new XRPCError(ResponseType.UpstreamTimeout, UPSTREAM_TIMED_OUT, "UpstreamTimeout");
};

const BLOB_MISSING =
	"A file this change refers to is missing from the Space's host. Upload it again.";

const asMissingBlob = (error: unknown): XRPCError | null => {
	if (!(error instanceof XrpcError) || !error.missingBlob) return null;

	return new InvalidRequestError(BLOB_MISSING, "BlobNotFound");
};

const asRetryLater = (error: unknown): RetryLaterError | null => {
	if (error instanceof RetryLaterError) return error;

	if (error instanceof XrpcError && error.isRateLimited) {
		return new RetryLaterError(UPSTREAM_RATE_LIMITED, "RateLimitExceeded", error.retryAfterSeconds);
	}

	return null;
};

export const respondWithError = (log: Pick<Logger, "error" | "warn">): ErrorRequestHandler => {
	return (error: unknown, _req, res, next) => {
		const retryLater = asRetryLater(error);
		const upstreamTimeout = asUpstreamTimeout(error);

		const xrpcError =
			retryLater ?? upstreamTimeout ?? asMissingBlob(error) ?? XRPCError.fromError(error);

		if (upstreamTimeout && error instanceof XrpcError) {
			log.warn({ method: error.method }, "route.upstreamTimeout");
		} else if (xrpcError.statusCode >= 500 && !isClientAbort(error)) {
			reportFailure(error, { stage: "route", status: xrpcError.statusCode });

			log.error(
				{
					name: error instanceof Error ? error.name : typeof error,
					status: xrpcError.statusCode,
					reason: error instanceof Error ? error.message : String(error),
					cause:
						error instanceof Error && error.cause instanceof Error
							? error.cause.message
							: undefined,
					stack: error instanceof Error ? error.stack : undefined,
				},
				"route.unhandled",
			);
		}

		if (res.headersSent) {
			next(error);

			return;
		}

		if (retryLater?.retryAfterSeconds) {
			res.setHeader("retry-after", String(Math.ceil(retryLater.retryAfterSeconds)));
		}

		res.status(xrpcError.statusCode).json(xrpcError.payload);
	};
};
