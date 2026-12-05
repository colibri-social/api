import { InvalidRequestError } from "@atproto/xrpc-server";
import type { RateLimitKeyView, RateLimitProbe } from "@colibri-social/community";
import { asDatetime, asDid, type social } from "@colibri-social/lexicons";
import type { AppContext } from "../context.js";
import { communityNotFound, hostedByColibri, requireAdmin } from "./hosting-access.js";

type RateLimitKeyWire = social.colibri.beta.community.getHosting.RateLimitKeyView;

const PROBE_FAILURES: Record<Exclude<RateLimitProbe, "valid">, [string, string]> = {
	keyRejected: ["KeyRejected", "the server still rate limited a request carrying this key"],
	rateLimitsOff: ["RateLimitsOff", "the server has no rate limits to bypass"],
	unreachable: ["HostUnreachable", "the server could not be reached to check the key"],
};

export const rateLimitKeyViewOf = (view: RateLimitKeyView): RateLimitKeyWire => {
	return {
		status: view.status,
		setBy: asDid(view.setBy),
		setAt: asDatetime(view.setAt),
		...(view.rejectedAt ? { rejectedAt: asDatetime(view.rejectedAt) } : {}),
	};
};

export const handleSetHostRateLimitKey = async (
	ctx: AppContext,
	caller: string,
	input: { community: string; key: string },
): Promise<social.colibri.beta.community.setHostRateLimitKey.$OutputBody> => {
	await requireAdmin(ctx, input.community, caller);

	const record = await ctx.credentials.describe(input.community);

	if (!record) throw communityNotFound();

	if (hostedByColibri(ctx, record)) {
		throw new InvalidRequestError(
			"this community lives on Colibri's own server, which needs no key",
			"HostedByColibri",
		);
	}

	const key = input.key.trim();

	if (!key) throw new InvalidRequestError("the key is empty", "InvalidRequest");

	const probe = await ctx.rateLimitKeys.probe(record.pdsEndpoint, key);

	if (probe !== "valid") {
		const [code, message] = PROBE_FAILURES[probe];

		ctx.log.info({ community: input.community, code }, "rateLimitKey.refused");

		throw new InvalidRequestError(message, code);
	}

	const view = await ctx.rateLimitKeys.set({
		community: input.community,
		pdsEndpoint: record.pdsEndpoint,
		key,
		setBy: caller,
	});

	ctx.log.info({ community: input.community }, "rateLimitKey.set");

	return { rateLimitKey: rateLimitKeyViewOf(view) };
};

export const handleDeleteHostRateLimitKey = async (
	ctx: AppContext,
	caller: string,
	input: { community: string },
): Promise<social.colibri.beta.community.deleteHostRateLimitKey.$OutputBody> => {
	await requireAdmin(ctx, input.community, caller);
	await ctx.rateLimitKeys.remove(input.community);

	ctx.log.info({ community: input.community }, "rateLimitKey.removed");

	return {};
};
