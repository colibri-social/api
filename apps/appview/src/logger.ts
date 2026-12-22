import { pino, stdSerializers } from "pino";
import type { Config } from "./config.js";
import { withoutQueryValues } from "./query-values.js";

export type Logger = ReturnType<typeof createLogger>;

export const createLogger = (config: Pick<Config, "LOG_LEVEL" | "NODE_ENV">) => {
	return pino({
		level: config.LOG_LEVEL,
		serializers: {
			err: withoutQueryValues(stdSerializers.err),
			error: withoutQueryValues(stdSerializers.errWithCause),
		},
		...(config.NODE_ENV === "development"
			? { transport: { target: "pino-pretty", options: { colorize: true } } }
			: {}),
	});
};
