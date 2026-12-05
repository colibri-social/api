import type { CredentialRecord, RateLimitProbe } from "@colibri-social/community";
import { beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "../context.js";
import { handleDeleteHostRateLimitKey, handleSetHostRateLimitKey } from "./host-rate-limit-key.js";

const OURS = "https://pds.ours.test";
const THEIRS = "https://pds.nightowls.example.com";
const COMMUNITY = "did:plc:communityxxxxxxxxxxxxxxxxxxx";
const OWNER = "did:plc:ownerxxxxxxxxxxxxxxxxxxxxxxxx";
const STRANGER = "did:plc:strangerxxxxxxxxxxxxxxxxxxxxx";

let ctx: AppContext;
let record: CredentialRecord | null;
let probe: RateLimitProbe;
let probed: Array<{ service: string; key: string }>;
let stored: Array<{ community: string; pdsEndpoint: string; key: string; setBy: string }>;
let removed: string[];

const ownRecord = (): CredentialRecord => {
	return {
		community: COMMUNITY,
		pdsEndpoint: THEIRS,
		identifier: "nightowls.example.com",
		source: "oauth",
		connectedBy: OWNER,
		needsReauthAt: null,
		handOver: null,
		createdAt: "2026-10-01T00:00:00.000Z",
	};
};

const errorOf = async (run: () => Promise<unknown>) => {
	return run().then(
		() => {
			throw new Error("expected a failure");
		},
		(error: { error?: string; customErrorName?: string }) => error.customErrorName ?? error.error,
	);
};

beforeEach(() => {
	record = ownRecord();
	probe = "valid";
	probed = [];
	stored = [];
	removed = [];

	ctx = {
		pds: { service: OURS },
		log: { warn: () => {}, info: () => {} },
		loader: {
			community: async (did: string) => (did === COMMUNITY ? { did } : null),
			authz: async (community: string, actor: string) => ({
				actor,
				community,
				isOwner: actor === OWNER,
				isBanned: false,
				member: null,
				roles: actor === OWNER ? [{ protected: true, position: 0 }] : [],
			}),
		},
		credentials: {
			describe: async () => record,
		},
		rateLimitKeys: {
			probe: async (service: string, key: string) => {
				probed.push({ service, key });

				return probe;
			},
			set: async (input: (typeof stored)[number]) => {
				stored.push(input);

				return { status: "active", setBy: input.setBy, setAt: "2026-12-05T12:00:00.000Z" };
			},
			remove: async (community: string) => {
				removed.push(community);
			},
		},
	} as unknown as AppContext;
});

describe("setHostRateLimitKey", () => {
	it("checks the key against the Space's server before storing it", async () => {
		const result = await handleSetHostRateLimitKey(ctx, OWNER, {
			community: COMMUNITY,
			key: "  bypass-key  ",
		});

		expect(probed).toEqual([{ service: THEIRS, key: "bypass-key" }]);

		expect(stored).toEqual([
			{ community: COMMUNITY, pdsEndpoint: THEIRS, key: "bypass-key", setBy: OWNER },
		]);

		expect(result.rateLimitKey).toEqual({
			status: "active",
			setBy: OWNER,
			setAt: "2026-12-05T12:00:00.000Z",
		});
	});

	it.each([
		["keyRejected", "KeyRejected"],
		["rateLimitsOff", "RateLimitsOff"],
		["unreachable", "HostUnreachable"],
	] as const)("refuses a key when the check reports %s", async (outcome, code) => {
		probe = outcome;

		expect(
			await errorOf(() =>
				handleSetHostRateLimitKey(ctx, OWNER, { community: COMMUNITY, key: "bypass-key" }),
			),
		).toBe(code);

		expect(stored).toEqual([]);
	});

	it("refuses Spaces that live on Colibri's server", async () => {
		record = { ...ownRecord(), pdsEndpoint: OURS, source: "provisioned", connectedBy: null };

		expect(
			await errorOf(() =>
				handleSetHostRateLimitKey(ctx, OWNER, { community: COMMUNITY, key: "bypass-key" }),
			),
		).toBe("HostedByColibri");

		expect(probed).toEqual([]);
	});

	it("refuses an empty key", async () => {
		expect(
			await errorOf(() =>
				handleSetHostRateLimitKey(ctx, OWNER, { community: COMMUNITY, key: "   " }),
			),
		).toBe("InvalidRequest");
	});

	it("only lets administrators set a key", async () => {
		expect(
			await errorOf(() =>
				handleSetHostRateLimitKey(ctx, STRANGER, { community: COMMUNITY, key: "bypass-key" }),
			),
		).toBe("Forbidden");

		expect(probed).toEqual([]);
	});

	it("reports an unknown community", async () => {
		expect(
			await errorOf(() =>
				handleSetHostRateLimitKey(ctx, OWNER, {
					community: "did:plc:missingxxxxxxxxxxxxxxxxxxxxxx",
					key: "bypass-key",
				}),
			),
		).toBe("CommunityNotFound");
	});
});

describe("deleteHostRateLimitKey", () => {
	it("removes the key", async () => {
		await handleDeleteHostRateLimitKey(ctx, OWNER, { community: COMMUNITY });

		expect(removed).toEqual([COMMUNITY]);
	});

	it("only lets administrators remove a key", async () => {
		expect(
			await errorOf(() => handleDeleteHostRateLimitKey(ctx, STRANGER, { community: COMMUNITY })),
		).toBe("Forbidden");

		expect(removed).toEqual([]);
	});
});
