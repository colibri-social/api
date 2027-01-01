import { envFlag } from "./env-flag.js";

if (envFlag(process.env.SENTRY_TRACING, false)) {
	// @ts-expect-error
	await import("@sentry/node/preload");
}
