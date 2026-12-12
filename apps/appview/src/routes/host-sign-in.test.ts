import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import type { Request, Response, Router } from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "../context.js";
import { HOST_OAUTH_PATHS } from "../host-oauth.js";
import { mountHostOAuthRoutes } from "./host-sign-in.js";
import { handleAuthorizeHost, handleGetHostAuthorization } from "./hosting.js";

const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
const OWNER = "did:plc:ownerxxxxxxxxxxxxxxxxxxxxxxxx";
const RETURN_URL = "https://colibri.test/app";

type Handler = (req: Request, res: Response) => Promise<void>;

let database: TestDatabase;
let ctx: AppContext;
let states: Map<string, string>;
let releaseSetup: () => void;
let setupStarted: Promise<void>;

const deferred = () => {
	let resolve: () => void = () => {};

	const promise = new Promise<void>((done) => {
		resolve = done;
	});

	return { promise, resolve };
};

const signInAs = (did: string, request: string) => {
	const started = deferred();
	const release = deferred();

	setupStarted = started.promise;
	releaseSetup = release.resolve;

	const listSpaces = async () => {
		started.resolve();
		await release.promise;

		return { spaces: [] };
	};

	return {
		request,
		session: { did },
		host: {
			pds: { service: "https://pds.example.com", listSpaces },
			session: { did, handle: "nightowls.example.com" },
		},
	};
};

const build = () => {
	ctx = {
		database,
		pds: { service: "https://pds.ours.test" },
		config: { HOST_OAUTH_RETURN_URL: RETURN_URL },
		sync: { wake: () => {} },
		log: { warn: () => {}, info: () => {}, error: () => {} },
		hostOAuth: {
			authorize: async (_identifier: string, request: string) => {
				states.set(request, request);

				return new URL(`https://auth.test/authorize?state=${request}`);
			},
			pendingRequest: async (params: URLSearchParams) => {
				return states.get(params.get("state") ?? "");
			},
			callback: async (params: URLSearchParams) => {
				const request = params.get("state") ?? "";

				states.delete(request);

				return signInAs(COMMUNITY, request);
			},
		},
		identity: {
			kemKeyFor: async () => "did:key:zDnaekem",
		},
		loader: {
			community: async (did: string) => (did === COMMUNITY ? { did } : null),
			authz: async (community: string, actor: string) => ({
				actor,
				community,
				isOwner: false,
				isBanned: false,
				member: null,
				roles: actor === OWNER ? [{ protected: true, position: 0 }] : [],
			}),
		},
		credentials: {
			storeOAuth: async () => {},
		},
	} as unknown as AppContext;
};

const callbackHandler = (): Handler => {
	const routes = new Map<string, Handler>();

	const router = {
		get: (path: string, handler: Handler) => {
			routes.set(path, handler);
		},
	} as unknown as Router;

	mountHostOAuthRoutes(ctx, router);

	const handler = routes.get(HOST_OAUTH_PATHS.callback);

	if (!handler) throw new Error("no callback route");

	return handler;
};

const callback = (request: string) => {
	const redirected = deferred();
	let location: string | undefined;

	const res = {
		headersSent: false,
		redirect: (_status: number, url: string) => {
			location = url;
			res.headersSent = true;
			redirected.resolve();
		},
	};

	const req = {
		originalUrl: `${HOST_OAUTH_PATHS.callback}?state=${request}&code=abc`,
		path: HOST_OAUTH_PATHS.callback,
	};

	const finished = callbackHandler()(req as Request, res as unknown as Response);

	return {
		finished,
		redirected: redirected.promise.then(() => new URL(location ?? "")),
	};
};

beforeEach(async () => {
	database = await openTestDatabase();
	states = new Map();
	build();
});

afterEach(async () => {
	await database.destroy();
});

describe("host sign-in callback", () => {
	it("returns to the app before it sets up the community", async () => {
		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: COMMUNITY,
			intent: "reconnect",
			community: COMMUNITY,
		});

		const { finished, redirected } = callback(request);
		const location = await redirected;

		expect(location.origin + location.pathname).toBe(RETURN_URL);
		expect(location.searchParams.get("hostStatus")).toBe("signedIn");
		expect(location.searchParams.get("hostRequest")).toBe(request);

		await setupStarted;

		await expect(handleGetHostAuthorization(ctx, OWNER, request)).resolves.toEqual({
			status: "signedIn",
		});

		releaseSetup();
		await finished;

		await expect(handleGetHostAuthorization(ctx, OWNER, request)).resolves.toEqual({
			status: "done",
			community: COMMUNITY,
		});
	});

	it("sends a repeated callback back to the app without running it again", async () => {
		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: COMMUNITY,
			intent: "reconnect",
			community: COMMUNITY,
		});

		const first = callback(request);

		await first.redirected;
		await setupStarted;

		const second = callback(request);

		await expect(second.redirected).resolves.toEqual(new URL(RETURN_URL));

		releaseSetup();
		await Promise.all([first.finished, second.finished]);
	});
});

describe("a sign-in stuck in setup", () => {
	it("reads as failed after five minutes", async () => {
		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: COMMUNITY,
			intent: "reconnect",
			community: COMMUNITY,
		});

		await database.db.update(database.tables.hostAuthorizations).set({
			status: "signedIn",
			updatedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString(),
		});

		await expect(handleGetHostAuthorization(ctx, OWNER, request)).resolves.toEqual({
			status: "failed",
			failure: "failed",
		});
	});

	it("keeps waiting for a recent one", async () => {
		const { request } = await handleAuthorizeHost(ctx, OWNER, {
			identifier: COMMUNITY,
			intent: "reconnect",
			community: COMMUNITY,
		});

		await database.db.update(database.tables.hostAuthorizations).set({
			status: "signedIn",
			updatedAt: new Date().toISOString(),
		});

		await expect(handleGetHostAuthorization(ctx, OWNER, request)).resolves.toEqual({
			status: "signedIn",
		});
	});
});
