import { OAuthResolverError } from "@atproto/oauth-client-node";
import {
	InvalidRequestError,
	ResponseType,
	UpstreamFailureError,
	XRPCError,
} from "@atproto/xrpc-server";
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

const BLOB_TOO_LARGE = "This file is too big for the Space's host. Pick a smaller one.";

const asPayloadTooLarge = (error: unknown): XRPCError | null => {
	if (!(error instanceof XrpcError) || error.status !== 413) return null;

	return new InvalidRequestError(BLOB_TOO_LARGE, "BlobTooLarge");
};

const RECORD_REFUSED =
	"This Space's host doesn't accept links to messages in Spaces. Ask the host's admin to update it.";

const asRefusedRecord = (error: unknown): XRPCError | null => {
	if (!(error instanceof XrpcError) || !error.isRecordUriRefused) return null;

	return new InvalidRequestError(RECORD_REFUSED, "UpstreamRefusedRecord");
};

const UPSTREAM_FAILED = "This Space's host isn't working right now. Try again later.";

const isUpstreamFailure = (error: unknown): boolean => {
	if (error instanceof OAuthResolverError) return true;

	return error instanceof XrpcError && error.isServerFailure;
};

const asUpstreamFailure = (error: unknown): XRPCError | null => {
	if (!isUpstreamFailure(error)) return null;

	return new XRPCError(ResponseType.UpstreamFailure, UPSTREAM_FAILED, "UpstreamFailure");
};

const upstreamErrorContext = (error: unknown) => {
	return {
		method: error instanceof XrpcError ? error.method : undefined,
		reason: error instanceof Error ? error.message : String(error),
	};
};

export const upstreamRateLimited = (retryAfterSeconds: number | null): RetryLaterError => {
	return new RetryLaterError(UPSTREAM_RATE_LIMITED, "RateLimitExceeded", retryAfterSeconds);
};

const asRetryLater = (error: unknown): RetryLaterError | null => {
	if (error instanceof RetryLaterError) return error;

	if (error instanceof XrpcError && error.isRateLimited) {
		return upstreamRateLimited(error.retryAfterSeconds);
	}

	return null;
};

const hostFailureBehind = (error: unknown): unknown => {
	if (!(error instanceof UpstreamFailureError)) return error;

	return error.cause instanceof XrpcError && error.cause.isServerFailure ? error.cause : error;
};

export const respondWithError = (log: Pick<Logger, "error" | "warn">): ErrorRequestHandler => {
	return (thrown: unknown, _req, res, next) => {
		const error = hostFailureBehind(thrown);
		const retryLater = asRetryLater(error);
		const upstreamTimeout = asUpstreamTimeout(error);
		const upstreamFailure = asUpstreamFailure(error);
		const refusedRecord = asRefusedRecord(error);

		const xrpcError =
			retryLater ??
			upstreamTimeout ??
			upstreamFailure ??
			refusedRecord ??
			asMissingBlob(error) ??
			asPayloadTooLarge(error) ??
			XRPCError.fromError(error);

		if (retryLater && error instanceof XrpcError) {
			log.warn(
				{ method: error.method, retryAfterSeconds: error.retryAfterSeconds },
				"route.upstreamRateLimited",
			);
		} else if (upstreamTimeout && error instanceof XrpcError) {
			log.warn({ method: error.method }, "route.upstreamTimeout");
		} else if (upstreamFailure) {
			log.warn(upstreamErrorContext(error), "route.upstreamFailure");
		} else if (refusedRecord) {
			log.warn(upstreamErrorContext(error), "route.upstreamRefusedRecord");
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
