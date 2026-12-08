import type { BurstHit, BurstWindow, RecordRef } from "@colibri-social/projections";
import type { Announcer } from "./announce.js";
import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import { count } from "./metrics.js";
import type { ServerFrame } from "./ws/events.js";

export type RateLimitSource = "sync" | "polyfill";

type RateLimitTable = Pick<Config, "RATE_LIMIT_MESSAGES" | "RATE_LIMIT_REACTIONS">;

const windowView = (window: BurstWindow) => {
	return {
		windowMs: window.ms,
		channel: window.channel,
		space: window.space,
		global: window.global,
	};
};

export const rateLimitsView = (config: RateLimitTable) => {
	return {
		messages: config.RATE_LIMIT_MESSAGES.map(windowView),
		reactions: config.RATE_LIMIT_REACTIONS.map(windowView),
	};
};

export const rateLimitsFrame = (config: RateLimitTable): ServerFrame => {
	return {
		$type: "social.colibri.beta.sync.defs#rateLimits",
		...rateLimitsView(config),
	};
};

const rateLimitedFrame = (ref: RecordRef, hit: BurstHit): ServerFrame => {
	return {
		$type: "social.colibri.beta.sync.defs#rateLimited",
		space: ref.space.uri,
		collection: ref.collection,
		rkey: ref.rkey,
		scope: hit.scope,
		windowMs: hit.windowMs,
		limit: hit.limit,
	};
};

export class RateLimitReporter {
	private announcer: Pick<Announcer, "toUser"> | null = null;

	constructor(private readonly log: Pick<Logger, "warn">) {}

	attach = (announcer: Pick<Announcer, "toUser">): void => {
		this.announcer = announcer;
	};

	report = (ref: RecordRef, hit: BurstHit, source: RateLimitSource): void => {
		this.log.warn(
			{
				author: ref.author,
				space: ref.space.uri,
				community: ref.space.community,
				collection: ref.collection,
				rkey: ref.rkey,
				scope: hit.scope,
				windowMs: hit.windowMs,
				limit: hit.limit,
				source,
			},
			"record.rateLimited",
		);

		count("recordsRateLimited", {
			collection: ref.collection,
			scope: hit.scope,
			window: String(hit.windowMs),
			source,
		});

		if (source === "sync") this.announcer?.toUser(ref.author, rateLimitedFrame(ref, hit));
	};
}
