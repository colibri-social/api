import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer } from "@atproto/xrpc-server";
import type { Request, Response } from "express";
import { afterEach, describe, expect, it } from "vitest";
import { logRejectedBridgeImports } from "./bridge-import-log.js";

const IMPORT_PATH = "/xrpc/social.colibri.beta.bridge.importMessages";
const BRIDGE = "did:web:bridge.example.org";

const servers: HttpServer[] = [];

const tokenFrom = (iss: string) => {
	const claims = Buffer.from(JSON.stringify({ iss })).toString("base64url");

	return `e30.${claims}.signature`;
};

const start = async (status: number) => {
	const warnings: Array<{ fields: Record<string, unknown>; event: string }> = [];

	const log = {
		warn: (fields: Record<string, unknown>, event: string) => {
			warnings.push({ fields, event });
		},
	};

	const xrpc = createServer(undefined, {});

	xrpc.routes.use(logRejectedBridgeImports(log as never));

	xrpc.routes.post(IMPORT_PATH, (_req: Request, res: Response) => {
		res.status(status).json({
			error: "InvalidRequest",
			message: "blob too big (maximum 1000000, got 1252508) at $.messages[3].author.avatar",
		});
	});

	xrpc.routes.post("/xrpc/a.b.c", (_req: Request, res: Response) => {
		res.status(400).json({ error: "InvalidRequest", message: "nope" });
	});

	const http = createHttpServer(xrpc.router);

	servers.push(http);

	await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));

	const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

	return { url, warnings };
};

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
	);
});

describe("logRejectedBridgeImports", () => {
	it("logs a rejected import with its error and the calling bridge", async () => {
		const { url, warnings } = await start(400);

		await fetch(`${url}${IMPORT_PATH}`, {
			method: "POST",
			headers: { authorization: `Bearer ${tokenFrom(BRIDGE)}` },
			body: "{}",
		});

		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.event).toBe("bridge.import.rejected");

		expect(warnings[0]?.fields).toEqual({
			code: "InvalidRequest",
			status: 400,
			method: "social.colibri.beta.bridge.importMessages",
			bridge: BRIDGE,
			message: "blob too big (maximum 1000000, got 1252508) at $.messages[3].author.avatar",
		});
	});

	it("stays quiet for accepted imports, rate limits and other methods", async () => {
		const ok = await start(200);
		const limited = await start(429);

		await fetch(`${ok.url}${IMPORT_PATH}`, { method: "POST", body: "{}" });
		await fetch(`${ok.url}/xrpc/a.b.c`, { method: "POST", body: "{}" });
		await fetch(`${limited.url}${IMPORT_PATH}`, { method: "POST", body: "{}" });

		expect(ok.warnings).toHaveLength(0);
		expect(limited.warnings).toHaveLength(0);
	});
});
