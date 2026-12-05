import { InvalidRequestError } from "@atproto/xrpc-server";
import { CommunityCredentialError } from "@colibri-social/community";
import { asDatetime, type social } from "@colibri-social/lexicons";
import { XrpcError } from "@colibri-social/space";
import type { AppContext } from "../context.js";
import { requireAdmin } from "./hosting-access.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const handleHandOverHost = async (
	ctx: AppContext,
	caller: string,
	input: { community: string; email: string },
): Promise<social.colibri.beta.community.handOverHost.$OutputBody> => {
	await requireAdmin(ctx, input.community, caller);

	const email = input.email.trim();

	if (!EMAIL.test(email)) {
		throw new InvalidRequestError("that email address doesn't look right", "InvalidRequest");
	}

	try {
		const result = await ctx.credentials.handOver(input.community, {
			email,
			handedOverBy: caller,
		});

		return {
			identifier: result.identifier,
			password: result.password,
			expiresAt: asDatetime(result.expiresAt),
		};
	} catch (error) {
		if (error instanceof CommunityCredentialError && error.failure === "handOverUnavailable") {
			throw new InvalidRequestError(error.message, "HandOverUnavailable");
		}

		if (error instanceof XrpcError) {
			throw new InvalidRequestError(error.message, "UpstreamFailure");
		}

		throw error;
	}
};
