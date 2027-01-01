import { createServer, type Server } from "@atproto/xrpc-server";
import type { Request, Response } from "express";
import { authVerifiers } from "./auth.js";
import { isWrite } from "./cluster/write-proxy.js";
import type { AppContext } from "./context.js";
import { corsMiddleware, nodeHeaderMiddleware } from "./cors.js";
import { didDocumentForHost } from "./did-web.js";
import { createFederationRouter } from "./federation/router.js";
import { record, xrpcMethod } from "./metrics.js";
import { registerPolyfillRoutes } from "./polyfill/routes.js";
import { logRejectedUploads } from "./polyfill/upload-log.js";
import { rateLimitOptions } from "./rate-limits.js";
import { registerActorRoutes } from "./routes/actor.js";
import { registerActorWriteRoutes } from "./routes/actor-write.js";
import { asyncHandler } from "./routes/async-handler.js";
import { mountBlobRoutes } from "./routes/blob.js";
import { registerBridgeRoutes } from "./routes/bridge.js";
import { logRejectedBridgeImports } from "./routes/bridge-import-log.js";
import { registerCategoryRoutes } from "./routes/category.js";
import { registerChannelRoutes } from "./routes/channel.js";
import { registerChannelWriteRoutes } from "./routes/channel-write.js";
import { registerCommunityRoutes } from "./routes/community.js";
import { registerCommunityWriteRoutes } from "./routes/community-write.js";
import { registerEmbedRoutes } from "./routes/embed.js";
import { mountEmbedMediaRoutes } from "./routes/embed-media.js";
import { registerEmojiRoutes } from "./routes/emoji/index.js";
import { registerFederationRoutes } from "./routes/federation.js";
import { mountHostOAuthRoutes } from "./routes/host-sign-in.js";
import { registerHostingRoutes } from "./routes/hosting.js";
import { mountIdentityRoutes } from "./routes/identity.js";
import { registerModerationRoutes } from "./routes/moderation.js";
import { registerNotificationRoutes } from "./routes/notification.js";
import { registerProtocolRoutes } from "./routes/protocol.js";
import { registerRoleRoutes } from "./routes/role.js";
import { registerServerRoutes } from "./routes/server.js";
import { registerThreadRoutes } from "./routes/thread.js";
import { registerThreadWriteRoutes } from "./routes/thread-write.js";
import { registerVoiceRoutes } from "./routes/voice.js";
import { createTtlCache } from "./ttl-cache.js";
import { respondWithError } from "./xrpc-errors.js";

const BANNER = `           _ _ _          _                  _       _
          | (_) |        (_)                (_)     | |
  ___ ___ | |_| |__  _ __ _   ___  ___   ___ _  __ _| |
 / __/ _ \\| | | '_ \\| '__| | / __|/ _ \\ / __| |/ _\` | |
| (_| (_) | | | |_) | |  | |_\\__ \\ (_) | (__| | (_| | |
 \\___\\___/|_|_|_.__/|_|  |_(_)___/\\___/ \\___|_|\\__,_|_|


This is an AT Protocol Application View (AppView) for the "colibri.social" application.

Most API routes are under /xrpc/

Docs: https://colibri.social/docs
Code: https://github.com/colibri-social/api
Protocol: https://atproto.com
`;

const DATABASE_CHECK_TTL_MS = 1_000;

export type AppServerOptions = {
	api: boolean;
};

export const createAppServer = (
	ctx: AppContext,
	{ api }: AppServerOptions = { api: true },
): Server => {
	const server = createServer(undefined, {
		payload: { jsonLimit: 1_000_000, blobLimit: 20 * 1024 * 1024 },
		catchall: undefined,
		rateLimits: rateLimitOptions(ctx.config),
	});

	const databaseChecks = createTtlCache<void>({
		ttlMs: DATABASE_CHECK_TTL_MS,
		maxEntries: 1,
	});

	const app = server.routes;

	app.use((req: Request, res: Response, next: () => void) => {
		const method = xrpcMethod(req.path);

		if (!method) {
			next();

			return;
		}

		const started = performance.now();

		res.once("finish", () => {
			record("xrpcDuration", (performance.now() - started) / 1000, {
				method: res.statusCode === 501 ? "other" : method,
				status: res.statusCode,
			});
		});

		next();
	});

	app.use(logRejectedUploads(ctx.log, ctx.config.NODE_ID ?? null));
	app.use(logRejectedBridgeImports(ctx.log));
	app.use(nodeHeaderMiddleware(ctx.config.NODE_ID, ctx.config.NODE_REGION));
	app.use(corsMiddleware(ctx.config.corsOrigins));

	app.use(
		createFederationRouter({
			acceptsForwarded: ctx.config.FEDERATION_ENABLED,
			hosts: ctx.spaceHosts,
			forward: ctx.forwarder,
			verifyUser: async (token, lxm) => (await ctx.serviceAuth.verify(token, lxm)).did,
			log: ctx.log,
		}),
	);

	app.use((req: Request, res: Response, next: (error?: unknown) => void) => {
		const proxy = ctx.writeProxy;

		if (!proxy?.forwarding || !isWrite(req) || ctx.drain.parked) {
			next();

			return;
		}

		proxy.handle(req, res).catch(next);
	});

	app.use((req: Request, res: Response, next: () => void) => {
		if (!ctx.drain.parked) {
			next();

			return;
		}

		res.status(503).json({
			status: "maintenance",
			did: ctx.config.APPVIEW_DID,
			...(req.path === "/health" ? {} : { error: "NodeParked" }),
		});
	});

	const auth = authVerifiers(ctx);
	const deps = { server, ctx, auth };

	if (api) {
		registerXrpcRoutes(deps);
	}

	app.get("/", (_req: Request, res: Response) => {
		res.type("text/plain").send(BANNER);
	});

	app.get(
		"/health",
		asyncHandler(ctx, "health.failed", async (_req: Request, res: Response) => {
			if (ctx.drain.draining) {
				res.status(503).json({
					status: "draining",
					did: ctx.config.APPVIEW_DID,
					deadline: ctx.drain.deadline?.toISOString(),
				});

				return;
			}

			const overload = ctx.load?.reasons() ?? [];

			if (overload.length > 0) {
				res.status(503).json({
					status: "overloaded",
					did: ctx.config.APPVIEW_DID,
					reasons: overload,
				});

				return;
			}

			try {
				await databaseChecks.get("local", () => ctx.database.pingLocal());
			} catch (error) {
				ctx.log.error({ err: error }, "health.databaseUnreachable");

				res.status(503).json({
					status: "degraded",
					did: ctx.config.APPVIEW_DID,
					database: "down",
				});

				return;
			}

			res.json({ status: "ok", did: ctx.config.APPVIEW_DID, database: "up" });
		}),
	);

	app.get("/.well-known/did.json", (req: Request, res: Response) => {
		res.json(didDocumentForHost(ctx.didDocuments, req.headers.host));
	});

	if (api) {
		mountBlobRoutes(ctx, app);
		mountEmbedMediaRoutes(ctx, app);
		mountIdentityRoutes(ctx, app);
		mountHostOAuthRoutes(ctx, app);
	}

	app.use(respondWithError(ctx.log));

	return server;
};

const registerXrpcRoutes = (deps: Parameters<typeof registerProtocolRoutes>[0]): void => {
	registerProtocolRoutes(deps);
	registerActorRoutes(deps);
	registerActorWriteRoutes(deps);
	registerCommunityRoutes(deps);
	registerCommunityWriteRoutes(deps);
	registerHostingRoutes(deps);
	registerBridgeRoutes(deps);
	registerModerationRoutes(deps);
	registerCategoryRoutes(deps);
	registerRoleRoutes(deps);
	registerChannelRoutes(deps);
	registerChannelWriteRoutes(deps);
	registerThreadRoutes(deps);
	registerThreadWriteRoutes(deps);
	registerVoiceRoutes(deps);
	registerEmbedRoutes(deps);
	registerEmojiRoutes(deps);
	registerNotificationRoutes(deps);
	registerFederationRoutes(deps);
	registerServerRoutes(deps);
	registerPolyfillRoutes(deps);
	// NOTE: Humming was dropped with the rebuild, implementation follows after reconsideration
};
