import { social } from "@colibri-social/lexicons";
import type { Request, Response } from "express";
import type { Logger } from "../logger.js";
import { xrpcMethod } from "../metrics.js";

const IMPORT_METHODS: ReadonlySet<string> = new Set([
	social.colibri.beta.bridge.importMessages.$nsid,
	social.colibri.beta.bridge.reportBackfill.$nsid,
]);

const RATE_LIMITED = 429;
const LOGGED_MESSAGE_CHARS = 500;

type ErrorBody = { error?: unknown; message?: unknown };

const textOf = (chunk: unknown): string | null => {
	if (typeof chunk === "string") return chunk;
	if (chunk instanceof Uint8Array) return Buffer.from(chunk).toString("utf8");

	return null;
};

const errorBodyOf = (text: string | null): ErrorBody => {
	if (!text) return {};

	try {
		const parsed: unknown = JSON.parse(text);

		return parsed && typeof parsed === "object" ? (parsed as ErrorBody) : {};
	} catch {
		return {};
	}
};

const callerOf = (req: Request): string | null => {
	const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
	const segment = token?.split(".")[1];

	if (!segment) return null;

	try {
		const claims: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));

		return claims && typeof claims === "object" && "iss" in claims && typeof claims.iss === "string"
			? claims.iss
			: null;
	} catch {
		return null;
	}
};

export const logRejectedBridgeImports = (log: Pick<Logger, "warn">) => {
	return (req: Request, res: Response, next: () => void) => {
		const method = xrpcMethod(req.path);

		if (!method || !IMPORT_METHODS.has(method)) {
			next();

			return;
		}

		const end = res.end.bind(res) as (...args: unknown[]) => Response;
		let response: string | null = null;

		res.end = ((...args: unknown[]) => {
			response = textOf(args[0]);

			return end(...args);
		}) as Response["end"];

		res.once("finish", () => {
			if (res.statusCode < 400 || res.statusCode === RATE_LIMITED) return;

			const body = errorBodyOf(response);

			log.warn(
				{
					code: typeof body.error === "string" ? body.error : null,
					status: res.statusCode,
					method,
					bridge: callerOf(req),
					message:
						typeof body.message === "string" ? body.message.slice(0, LOGGED_MESSAGE_CHARS) : null,
				},
				"bridge.import.rejected",
			);
		});

		next();
	};
};
