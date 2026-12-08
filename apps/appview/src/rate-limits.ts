import type { HandlerContext, Options } from "@atproto/xrpc-server";
import { MemoryRateLimiter } from "@atproto/xrpc-server";
import type { Config } from "./config.js";

type RateLimitConfig = Pick<
	Config,
	"RATE_LIMIT_REQUESTS" | "RATE_LIMIT_WRITES" | "RATE_LIMIT_WINDOW_SECONDS"
>;

export const WRITE_LIMIT = "writes";

const UNLIMITED_PREFIXES = [
	"/xrpc/social.colibri.beta.bridge.",
	"/xrpc/social.colibri.beta.federation.",
	"/xrpc/com.atproto.",
];

const callerDid = (ctx: Pick<HandlerContext, "auth">): string | null => {
	const credentials = (ctx.auth as { credentials?: { did?: unknown } } | undefined)?.credentials;

	return typeof credentials?.did === "string" ? credentials.did : null;
};

const clientIp = (ctx: Pick<HandlerContext, "req">): string | null => {
	const forwarded = ctx.req.headers["cf-connecting-ip"];

	if (typeof forwarded === "string" && forwarded.length > 0) return forwarded;

	return ctx.req.ip ?? ctx.req.socket.remoteAddress ?? null;
};

export const rateLimitKey = (ctx: Pick<HandlerContext, "auth" | "req">): string | null => {
	const did = callerDid(ctx);

	if (did) return `did:${did}`;

	const ip = clientIp(ctx);

	return ip ? `ip:${ip}` : null;
};

export const bypassesRateLimits = (ctx: Pick<HandlerContext, "req">): boolean => {
	const url = ctx.req.originalUrl ?? ctx.req.url ?? "";

	return UNLIMITED_PREFIXES.some((prefix) => url.startsWith(prefix));
};

export const rateLimitOptions = (config: RateLimitConfig): NonNullable<Options["rateLimits"]> => {
	const durationMs = config.RATE_LIMIT_WINDOW_SECONDS * 1000;

	return {
		creator: (options) => new MemoryRateLimiter(options),
		bypass: bypassesRateLimits,
		global: [
			{
				name: "requests",
				durationMs,
				points: config.RATE_LIMIT_REQUESTS,
				calcKey: rateLimitKey,
			},
		],
		shared: [
			{
				name: WRITE_LIMIT,
				durationMs,
				points: config.RATE_LIMIT_WRITES,
				calcKey: rateLimitKey,
			},
		],
	};
};
