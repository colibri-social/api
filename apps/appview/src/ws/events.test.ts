import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import {
	type ActorAuthz,
	anonymousAuthz,
	BASELINE_PERMISSIONS,
	type ChannelState,
	type RoleState,
} from "@colibri-social/community";
import { COLLECTIONS, channelSpace, preferencesSpace, SPACE_TYPES } from "@colibri-social/lexicons";
import { nextTid } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { type Announcer, readCursorEvent, silentAnnouncer } from "../announce.js";
import { createAuthzChanges } from "../authz-changes.js";
import type { AppContext } from "../context.js";
import { EventServer } from "./events.js";

const EVENTS_PATH = "/xrpc/social.colibri.beta.sync.subscribeEvents";

const COMMUNITY = "did:plc:2hnjxkqm6bpuvvpjbztkxxxx";
const ALICE = "did:plc:alicealicealicealicealic";
const BOB = "did:plc:bobbobbobbobbobbobbobbob";
const BRIDGE = "did:plc:bridgebridgebridgebridge";

const CHANNEL = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkgeneral");
const OTHER = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkbackstage");

type Frame = Record<string, unknown>;

const memberAuthz = (did: string): ActorAuthz => {
	return {
		actor: did,
		community: COMMUNITY,
		isOwner: false,
		isBanned: false,
		member: { did, roles: [], joinedAt: "2026-01-01T00:00:00.000Z", nickname: null },
		roles: [],
		baseline: BASELINE_PERMISSIONS,
	};
};

const insiderRole = (): RoleState => {
	return {
		rkey: "3lkinsiders",
		name: "Insiders",
		permissions: [],
		position: 1,
		hoisted: false,
		mentionable: false,
		protected: false,
		isDefault: false,
		channelOverrides: [],
	};
};

const openChannel = (space: string, skey: string): ChannelState => {
	return {
		space,
		skey,
		ownerOnly: false,
		allowedRoles: [],
		allowedMembers: [],
		visibleToRoles: [],
		visibleToMembers: [],
	};
};

const inboxes = new WeakMap<WebSocket, { held: Frame[]; waiting: ((frame: Frame) => void)[] }>();

const watch = (ws: WebSocket): WebSocket => {
	const inbox = { held: [] as Frame[], waiting: [] as ((frame: Frame) => void)[] };

	inboxes.set(ws, inbox);

	ws.on("message", (raw) => {
		const frame = JSON.parse(raw.toString()) as Frame;
		const waiting = inbox.waiting.shift();

		if (waiting) waiting(frame);
		else inbox.held.push(frame);
	});

	return ws;
};

const nextFrame = (ws: WebSocket): Promise<Frame> => {
	const inbox = inboxes.get(ws);

	if (!inbox) throw new Error("this socket is not being watched");

	const held = inbox.held.shift();

	if (held) return Promise.resolve(held);

	return new Promise((resolve) => inbox.waiting.push(resolve));
};

const nextFrameOfType = async (ws: WebSocket, suffix: string): Promise<Frame> => {
	const wanted = `social.colibri.beta.sync.defs#${suffix}`;

	for (;;) {
		const frame = await nextFrame(ws);

		if (frame.$type === wanted) return frame;
	}
};

const heldOfType = (ws: WebSocket, suffix: string): Frame[] => {
	return (inboxes.get(ws)?.held ?? []).filter(
		(frame) => frame.$type === `social.colibri.beta.sync.defs#${suffix}`,
	);
};

const waitForOpen = (ws: WebSocket): Promise<void> => {
	return new Promise((resolve, reject) => {
		ws.once("open", () => resolve());
		ws.once("error", reject);
	});
};

const send = (ws: WebSocket, frame: Frame): void => {
	ws.send(JSON.stringify(frame));
};

describe("EventServer", () => {
	let database: TestDatabase;
	let http: Server;
	let events: EventServer;
	let port: number;
	let notifyWrite: ReturnType<typeof vi.fn>;
	let channels: Map<string, ChannelState>;
	let authz: Map<string, ActorAuthz>;
	let authzChanges: ReturnType<typeof createAuthzChanges>;
	let bridgeLinks: Set<string>;
	let info: ReturnType<typeof vi.fn>;
	let syncHint: ReturnType<typeof vi.fn<Announcer["syncHint"]>>;
	let holdsMain: boolean;

	const buildCtx = (): AppContext => {
		channels = new Map<string, ChannelState>([
			[CHANNEL, openChannel(CHANNEL, "3lkgeneral")],
			[OTHER, openChannel(OTHER, "3lkbackstage")],
		]);

		authz = new Map<string, ActorAuthz>([
			[ALICE, memberAuthz(ALICE)],
			[BOB, memberAuthz(BOB)],
		]);

		authzChanges = createAuthzChanges();
		bridgeLinks = new Set<string>();

		const tokens = new Map<string, string>([
			["alice-token", ALICE],
			["bob-token", BOB],
			["bridge-token", BRIDGE],
		]);

		return {
			database,
			config: {
				RATE_LIMIT_MESSAGES: [{ ms: 1000, channel: 5, space: 8, global: 10 }],
				RATE_LIMIT_REACTIONS: [{ ms: 1000, channel: 10, space: 15, global: 20 }],
			},
			log: { info, warn: () => {}, debug: () => {}, error: () => {} },
			sync: { notifyWrite },
			voice: null,
			serviceAuth: {
				verify: async (token: string, lxm: string | null) => {
					const did = tokens.get(token);

					if (!did) throw new Error("invalid token");

					return { did, lxm };
				},
			},
			authzChanges,
			bridges: {
				mayRead: async (did: string, space: string) => did === BRIDGE && bridgeLinks.has(space),
			},
			loader: {
				channel: async (space: string) => channels.get(space) ?? null,
				categoryScopes: async () => new Map(),
				categoryScope: async () => null,
				roles: async () => [],
				spaceStates: async (space: string) => ({
					channel: channels.get(space) ?? null,
					thread: null,
				}),
				authz: async (community: string, actor: string) =>
					authz.get(actor) ?? anonymousAuthz(actor, community),
			},
		} as unknown as AppContext;
	};

	const connect = (token: string): WebSocket => {
		return watch(
			new WebSocket(`ws://127.0.0.1:${port}${EVENTS_PATH}`, {
				headers: { authorization: `Bearer ${token}` },
			}),
		);
	};

	const subscribed = async (ws: WebSocket, channel: string): Promise<Frame> => {
		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			channels: [channel],
		});

		return nextFrameOfType(ws, "subscribed");
	};

	const viewingChannelOf = async (did: string): Promise<string | null | undefined> => {
		const [row] = await database.db
			.select({ viewingChannel: database.tables.presenceConnections.viewingChannel })
			.from(database.tables.presenceConnections)
			.where(eq(database.tables.presenceConnections.did, did))
			.limit(1);

		return row?.viewingChannel;
	};

	const activeUntilOf = async (did: string): Promise<string | null | undefined> => {
		const [row] = await database.db
			.select({ activeUntil: database.tables.presenceConnections.activeUntil })
			.from(database.tables.presenceConnections)
			.where(eq(database.tables.presenceConnections.did, did))
			.limit(1);

		return row?.activeUntil;
	};

	const putChannelRow = async (
		space: string,
		skey: string,
		visibleToRoles: string[] = [],
	): Promise<void> => {
		await database.db.insert(database.tables.channels).values({
			space,
			community: COMMUNITY,
			spaceType: SPACE_TYPES.channelText,
			skey,
			name: skey,
			position: 0,
			ownerOnly: false,
			allowedRoles: [],
			allowedMembers: [],
			visibleToRoles,
			visibleToMembers: [],
		});
	};

	beforeEach(async () => {
		database = await openTestDatabase();
		notifyWrite = vi.fn();
		info = vi.fn();
		syncHint = vi.fn<Announcer["syncHint"]>();
		holdsMain = true;
		http = createServer();

		const ctx = buildCtx();

		events = new EventServer(ctx, {
			isMain: () => holdsMain,
		});

		ctx.announce = {
			...silentAnnouncer,
			syncHint,
			toChannel: (space, frame, except) => events.publishToChannel(space, frame, except),
			toTopics: (topics, frame) => events.publishTo(topics, frame),
		};

		events.attach(http);

		port = await new Promise<number>((resolve) => {
			http.listen(0, "127.0.0.1", () => resolve((http.address() as AddressInfo).port));
		});
	});

	afterEach(async () => {
		await events.close();
		await new Promise<void>((resolve) => http.close(() => resolve()));
		await database.destroy();
	});

	it("tells each socket whether this node takes writes, on connect and on every change", async () => {
		const ws = connect("alice-token");

		expect(await nextFrameOfType(ws, "writeState")).toEqual({
			$type: "social.colibri.beta.sync.defs#writeState",
			mode: "normal",
		});

		events.announceWriteState("queued");

		expect(await nextFrameOfType(ws, "writeState")).toMatchObject({ mode: "queued" });

		const late = connect("alice-token");

		expect(await nextFrameOfType(late, "writeState")).toMatchObject({ mode: "queued" });
		ws.close();
		late.close();
	});

	it("sends the rate limit table on connect", async () => {
		const ws = connect("alice-token");

		expect(await nextFrameOfType(ws, "rateLimits")).toEqual({
			$type: "social.colibri.beta.sync.defs#rateLimits",
			messages: [{ windowMs: 1000, channel: 5, space: 8, global: 10 }],
			reactions: [{ windowMs: 1000, channel: 10, space: 15, global: 20 }],
		});

		ws.close();
	});

	it("tells open sockets about a drain and turns new ones away", async () => {
		const ws = connect("alice-token");

		await nextFrameOfType(ws, "writeState");
		events.announceDrain(new Date("2026-11-15T13:21:38.302Z"), "update");

		expect(await nextFrameOfType(ws, "drainNotice")).toEqual({
			$type: "social.colibri.beta.sync.defs#drainNotice",
			deadline: "2026-11-15T13:21:38.302Z",
			reason: "update",
		});

		const late = new WebSocket(`ws://127.0.0.1:${port}${EVENTS_PATH}`, {
			headers: { authorization: "Bearer alice-token" },
		});

		const status = await new Promise<number | undefined>((resolve) => {
			late.once("unexpected-response", (_request, response) => resolve(response.statusCode));
			late.once("open", () => resolve(undefined));
		});

		expect(status).toBe(503);
		ws.close();
	});

	it("closes the remaining sockets as a service restart and logs who they were", async () => {
		const ws = watch(
			new WebSocket(`ws://127.0.0.1:${port}${EVENTS_PATH}`, {
				headers: {
					authorization: "Bearer alice-token",
					origin: "tauri://localhost",
					"user-agent": "Colibri Test",
				},
			}),
		);

		await nextFrameOfType(ws, "writeState");

		const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));

		events.closeForDrain();

		expect(await closed).toBe(1012);

		expect(info).toHaveBeenCalledWith(
			{
				connections: 1,
				clients: [{ origin: "tauri://localhost", userAgent: "Colibri Test", count: 1 }],
			},
			"drain.closingSockets",
		);
	});

	it("grants a subscription to a channel the caller can read", async () => {
		const ws = connect("alice-token");

		await waitForOpen(ws);

		expect(await subscribed(ws, CHANNEL)).toMatchObject({
			$type: "social.colibri.beta.sync.defs#subscribed",
			channels: [CHANNEL],
		});

		ws.close();
	});

	it("grants a community's readable channels without naming them", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");
		await putChannelRow(OTHER, "3lkbackstage", ["3lkinsiders"]);

		const ws = connect("alice-token");

		await waitForOpen(ws);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({
			communities: [COMMUNITY],
			channels: [CHANNEL],
		});

		ws.close();
	});

	it("lets a bridge subscribe to its linked channel and nothing else", async () => {
		bridgeLinks.add(CHANNEL);

		const ws = connect("bridge-token");

		await waitForOpen(ws);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			channels: [CHANNEL, OTHER],
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({ channels: [CHANNEL] });

		ws.close();
	});

	it("takes a channel back from a bridge once it is unlinked", async () => {
		bridgeLinks.add(CHANNEL);

		const ws = connect("bridge-token");

		await waitForOpen(ws);
		await subscribed(ws, CHANNEL);

		bridgeLinks.delete(CHANNEL);
		authzChanges.publish({ community: COMMUNITY, collection: COLLECTIONS.bridgeRegistration });

		expect(await nextFrameOfType(ws, "channelEvent")).toMatchObject({
			event: "delete",
			space: CHANNEL,
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({ channels: [] });

		ws.close();
	});

	it("keeps a bridge's channels when only a label changes", async () => {
		bridgeLinks.add(CHANNEL);

		const ws = connect("bridge-token");

		await waitForOpen(ws);
		await subscribed(ws, CHANNEL);

		bridgeLinks.delete(CHANNEL);
		authzChanges.publish({ community: COMMUNITY, collection: COLLECTIONS.label });
		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(heldOfType(ws, "channelEvent")).toEqual([]);
		expect(heldOfType(ws, "subscribed")).toEqual([]);

		ws.close();
	});

	it("hands thread events to a bridge holding a linked channel, and to nobody else", async () => {
		bridgeLinks.add(CHANNEL);

		const bridge = connect("bridge-token");
		const alice = connect("alice-token");

		await Promise.all([waitForOpen(bridge), waitForOpen(alice)]);
		await subscribed(bridge, CHANNEL);
		await subscribed(alice, CHANNEL);

		await events.publishToBridges(COMMUNITY, async (did) => ({
			$type: "social.colibri.beta.sync.defs#threadEvent",
			event: "delete",
			community: COMMUNITY,
			space: did,
		}));

		expect(await nextFrameOfType(bridge, "threadEvent")).toMatchObject({ space: BRIDGE });
		expect(heldOfType(alice, "threadEvent")).toEqual([]);

		bridge.close();
		alice.close();
	});

	it("stops handing thread events to a bridge once its last channel is unlinked", async () => {
		bridgeLinks.add(CHANNEL);

		const bridge = connect("bridge-token");

		await waitForOpen(bridge);
		await subscribed(bridge, CHANNEL);

		bridgeLinks.delete(CHANNEL);
		authzChanges.publish({ community: COMMUNITY, collection: COLLECTIONS.bridgeRegistration });
		await nextFrameOfType(bridge, "subscribed");

		const build = vi.fn(async () => null);

		await events.publishToBridges(COMMUNITY, build);
		expect(build).not.toHaveBeenCalled();

		bridge.close();
	});

	it("drops a community's channels when the community is unsubscribed", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");

		const ws = connect("alice-token");

		await waitForOpen(ws);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		await nextFrameOfType(ws, "subscribed");

		send(ws, {
			$type: "social.colibri.beta.sync.defs#unsubscribe",
			communities: [COMMUNITY],
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({
			communities: [],
			channels: [],
		});

		ws.close();
	});

	it("keeps delivering a community channel after a hold on it is released", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");

		const ws = connect("alice-token");

		await waitForOpen(ws);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		await nextFrameOfType(ws, "subscribed");
		await subscribed(ws, CHANNEL);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#unsubscribe",
			channels: [CHANNEL],
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({
			communities: [COMMUNITY],
			channels: [CHANNEL],
		});

		events.publishToChannel(CHANNEL, {
			$type: "social.colibri.beta.sync.defs#messageEvent",
			event: "delete",
			channel: CHANNEL,
			subject: { did: BOB, rkey: "3lkaaaaaaaaa7" },
		});

		expect(await nextFrameOfType(ws, "messageEvent")).toMatchObject({ channel: CHANNEL });

		ws.close();
	});

	it("drops a channel held only by an explicit hold once it is released", async () => {
		const ws = connect("alice-token");

		await waitForOpen(ws);
		await subscribed(ws, CHANNEL);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#unsubscribe",
			channels: [CHANNEL],
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({ channels: [] });

		ws.close();
	});

	it("keeps an explicitly held channel when its community is unsubscribed", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");
		await putChannelRow(OTHER, "3lkbackstage");

		const ws = connect("alice-token");

		await waitForOpen(ws);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		await nextFrameOfType(ws, "subscribed");
		await subscribed(ws, CHANNEL);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#unsubscribe",
			communities: [COMMUNITY],
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({
			communities: [],
			channels: [CHANNEL],
		});

		ws.close();
	});

	it("hands over a channel that a granted role just made readable", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");
		await putChannelRow(OTHER, "3lkbackstage", ["3lkinsiders"]);

		const ws = connect("alice-token");

		await waitForOpen(ws);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		await nextFrameOfType(ws, "subscribed");

		authz.set(ALICE, { ...memberAuthz(ALICE), roles: [insiderRole()] });
		authzChanges.publish({ community: COMMUNITY, collection: COLLECTIONS.member });

		expect(await nextFrameOfType(ws, "channelEvent")).toMatchObject({
			event: "create",
			community: COMMUNITY,
			space: OTHER,
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({
			channels: [CHANNEL, OTHER],
		});

		ws.close();
	});

	it("pushes a personalised channel update when a member override makes it read-only", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");

		const alice = connect("alice-token");
		const bob = connect("bob-token");

		await Promise.all([waitForOpen(alice), waitForOpen(bob)]);

		for (const ws of [alice, bob]) {
			send(ws, { $type: "social.colibri.beta.sync.defs#subscribe", communities: [COMMUNITY] });
			await nextFrameOfType(ws, "subscribed");
		}

		await database.db.update(database.tables.channels).set({
			permissionOverrides: [{ member: ALICE, allow: [], deny: ["message.send"] }],
		});

		authzChanges.publish({ community: COMMUNITY, collection: COLLECTIONS.channel });

		const update = await nextFrameOfType(alice, "channelEvent");

		expect(update).toMatchObject({
			event: "update",
			community: COMMUNITY,
			space: CHANNEL,
			channel: { space: CHANNEL, viewer: { canRead: true, canPost: false } },
		});

		expect(
			(update.channel as { viewer: { permissions: string[] } }).viewer.permissions,
		).not.toContain("message.send");

		await database.db.update(database.tables.channels).set({ permissionOverrides: [] });
		authzChanges.publish({ community: COMMUNITY, collection: COLLECTIONS.channel });

		expect(await nextFrameOfType(alice, "channelEvent")).toMatchObject({
			event: "update",
			channel: { viewer: { canPost: true } },
		});

		expect(heldOfType(bob, "channelEvent")).toEqual([]);

		alice.close();
		bob.close();
	});

	it("hands over a channel that was just created", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");

		const ws = connect("alice-token");

		await waitForOpen(ws);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		await nextFrameOfType(ws, "subscribed");

		await putChannelRow(OTHER, "3lkbackstage");
		authzChanges.publish({ community: COMMUNITY, collection: COLLECTIONS.channel });

		expect(await nextFrameOfType(ws, "channelEvent")).toMatchObject({
			event: "create",
			community: COMMUNITY,
			space: OTHER,
		});

		ws.close();
	});

	it("takes back a channel that a revoked role made unreadable", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");
		await putChannelRow(OTHER, "3lkbackstage", ["3lkinsiders"]);
		authz.set(ALICE, { ...memberAuthz(ALICE), roles: [insiderRole()] });

		const ws = connect("alice-token");

		await waitForOpen(ws);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({
			channels: [CHANNEL, OTHER],
		});

		authz.set(ALICE, memberAuthz(ALICE));
		authzChanges.publish({ community: COMMUNITY, collection: COLLECTIONS.member });

		expect(await nextFrameOfType(ws, "channelEvent")).toMatchObject({
			event: "delete",
			community: COMMUNITY,
			space: OTHER,
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({
			channels: [CHANNEL],
		});

		ws.close();
	});

	it("keeps a private channel's update away from anyone outside its audience", async () => {
		await putChannelRow(OTHER, "3lkbackstage", ["3lkinsiders"]);

		const ws = connect("alice-token");

		await waitForOpen(ws);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		await nextFrameOfType(ws, "subscribed");

		events.channelChanged(COMMUNITY, OTHER, "update");
		await vi.waitFor(() => expect(events.connectionCount).toBe(1));

		expect(heldOfType(ws, "channelEvent")).toEqual([]);

		ws.close();
	});

	it("stops delivering a channel once it is deleted", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");

		const ws = connect("alice-token");

		await waitForOpen(ws);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		await nextFrameOfType(ws, "subscribed");

		events.channelChanged(COMMUNITY, CHANNEL, "delete");

		expect(await nextFrameOfType(ws, "channelEvent")).toMatchObject({
			event: "delete",
			space: CHANNEL,
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({ channels: [] });

		ws.close();
	});

	it("stops delivering a community once it is deleted", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");

		const ws = connect("alice-token");

		await waitForOpen(ws);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		await nextFrameOfType(ws, "subscribed");

		events.communityDeleted(COMMUNITY);

		expect(await nextFrameOfType(ws, "communityEvent")).toMatchObject({
			event: "delete",
			community: COMMUNITY,
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({
			communities: [],
			channels: [],
		});

		ws.close();
	});

	it("tells a channel-only subscriber that its community is gone", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");

		const ws = connect("alice-token");

		await waitForOpen(ws);
		await subscribed(ws, CHANNEL);

		events.communityDeleted(COMMUNITY);

		expect(await nextFrameOfType(ws, "communityEvent")).toMatchObject({
			event: "delete",
			community: COMMUNITY,
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({ channels: [] });

		ws.close();
	});

	it("refuses to re-subscribe to a community that no longer exists", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");

		const ws = connect("alice-token");

		await waitForOpen(ws);

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		await nextFrameOfType(ws, "subscribed");

		events.communityDeleted(COMMUNITY);
		await nextFrameOfType(ws, "subscribed");

		authz.set(ALICE, anonymousAuthz(ALICE, COMMUNITY));
		channels.clear();

		send(ws, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		expect(await nextFrameOfType(ws, "subscribed")).toMatchObject({
			communities: [],
			channels: [],
		});

		ws.close();
	});

	it("leaves a socket that never held the community alone", async () => {
		await putChannelRow(CHANNEL, "3lkgeneral");

		const alice = connect("alice-token");
		const bob = connect("bob-token");

		await Promise.all([waitForOpen(alice), waitForOpen(bob)]);

		send(alice, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		await nextFrameOfType(alice, "subscribed");

		events.communityDeleted(COMMUNITY);
		await nextFrameOfType(alice, "communityEvent");
		await vi.waitFor(() => expect(events.connectionCount).toBe(2));

		expect(heldOfType(bob, "communityEvent")).toEqual([]);

		alice.close();
		bob.close();
	});

	it("passes a typing frame to the others in the channel", async () => {
		const alice = connect("alice-token");
		const bob = connect("bob-token");

		await Promise.all([waitForOpen(alice), waitForOpen(bob)]);
		await subscribed(alice, CHANNEL);
		await subscribed(bob, CHANNEL);

		send(alice, { $type: "social.colibri.beta.sync.defs#typing", channel: CHANNEL });

		expect(await nextFrameOfType(bob, "typingEvent")).toEqual({
			$type: "social.colibri.beta.sync.defs#typingEvent",
			did: ALICE,
			channel: CHANNEL,
		});

		alice.close();
		bob.close();
	});

	it("keeps typing in the space it was sent for", async () => {
		const alice = connect("alice-token");
		const bob = connect("bob-token");

		await Promise.all([waitForOpen(alice), waitForOpen(bob)]);
		await subscribed(alice, CHANNEL);
		await subscribed(alice, OTHER);
		await subscribed(bob, CHANNEL);

		send(alice, { $type: "social.colibri.beta.sync.defs#typing", channel: OTHER });
		send(alice, { $type: "social.colibri.beta.sync.defs#typing", channel: CHANNEL });

		expect(await nextFrameOfType(bob, "typingEvent")).toEqual({
			$type: "social.colibri.beta.sync.defs#typingEvent",
			did: ALICE,
			channel: CHANNEL,
		});

		expect(heldOfType(bob, "typingEvent")).toEqual([]);

		alice.close();
		bob.close();
	});

	it("builds a per-recipient frame from each subscriber's own DID", async () => {
		const alice = connect("alice-token");
		const bob = connect("bob-token");

		await Promise.all([waitForOpen(alice), waitForOpen(bob)]);
		await subscribed(alice, CHANNEL);
		await subscribed(bob, CHANNEL);

		events.publishToChannel(CHANNEL, (did) => ({
			$type: "social.colibri.beta.sync.defs#typingEvent",
			did,
			channel: CHANNEL,
		}));

		expect(await nextFrameOfType(alice, "typingEvent")).toMatchObject({ did: ALICE });
		expect(await nextFrameOfType(bob, "typingEvent")).toMatchObject({ did: BOB });

		alice.close();
		bob.close();
	});

	it("does not echo a typing frame back to whoever is typing", async () => {
		const alice = connect("alice-token");
		const bob = connect("bob-token");

		await Promise.all([waitForOpen(alice), waitForOpen(bob)]);
		await subscribed(alice, CHANNEL);
		await subscribed(bob, CHANNEL);

		send(alice, { $type: "social.colibri.beta.sync.defs#typing", channel: CHANNEL });
		await nextFrameOfType(bob, "typingEvent");

		expect(heldOfType(alice, "typingEvent")).toEqual([]);

		alice.close();
		bob.close();
	});

	it("ignores typing in a channel the caller never subscribed to", async () => {
		const alice = connect("alice-token");
		const bob = connect("bob-token");

		await Promise.all([waitForOpen(alice), waitForOpen(bob)]);
		await subscribed(bob, OTHER);

		send(alice, { $type: "social.colibri.beta.sync.defs#typing", channel: OTHER });
		await vi.waitFor(() => expect(events.connectionCount).toBe(2));

		expect(heldOfType(bob, "typingEvent")).toEqual([]);

		alice.close();
		bob.close();
	});

	it("pulls a channel the caller hinted it just wrote to", async () => {
		const alice = connect("alice-token");

		await waitForOpen(alice);
		await subscribed(alice, CHANNEL);

		const rev = nextTid();

		send(alice, { $type: "social.colibri.beta.sync.defs#wroteTo", space: CHANNEL, rev });

		await vi.waitFor(() =>
			expect(notifyWrite).toHaveBeenCalledWith(
				CHANNEL,
				ALICE,
				expect.objectContaining({ trigger: "clientHint", rev }),
			),
		);

		alice.close();
	});

	it("keeps a hint on the main node without forwarding it", async () => {
		const alice = connect("alice-token");

		await waitForOpen(alice);
		await subscribed(alice, CHANNEL);

		send(alice, {
			$type: "social.colibri.beta.sync.defs#wroteTo",
			space: CHANNEL,
		});

		await vi.waitFor(() => expect(notifyWrite).toHaveBeenCalled());

		expect(syncHint).not.toHaveBeenCalled();

		alice.close();
	});

	it("forwards a hint to the main node without syncing it when this node is not main", async () => {
		holdsMain = false;

		const alice = connect("alice-token");

		await waitForOpen(alice);
		await subscribed(alice, CHANNEL);

		const rev = nextTid();

		send(alice, {
			$type: "social.colibri.beta.sync.defs#wroteTo",
			space: CHANNEL,
			rev,
		});

		await vi.waitFor(() =>
			expect(syncHint).toHaveBeenCalledWith(
				CHANNEL,
				ALICE,
				expect.objectContaining({ trigger: "clientHint", rev }),
			),
		);

		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(notifyWrite).not.toHaveBeenCalled();

		alice.close();
	});

	it("pulls a readable space the caller never subscribed to", async () => {
		const alice = connect("alice-token");

		await waitForOpen(alice);
		await subscribed(alice, CHANNEL);

		send(alice, { $type: "social.colibri.beta.sync.defs#wroteTo", space: OTHER });

		await vi.waitFor(() =>
			expect(notifyWrite).toHaveBeenCalledWith(
				OTHER,
				ALICE,
				expect.objectContaining({ trigger: "clientHint" }),
			),
		);

		alice.close();
	});

	it("ignores a write hint for a space the caller cannot read", async () => {
		const alice = connect("alice-token");

		await waitForOpen(alice);
		await subscribed(alice, CHANNEL);

		send(alice, {
			$type: "social.colibri.beta.sync.defs#wroteTo",
			space: channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkunknown"),
		});

		send(alice, { $type: "social.colibri.beta.sync.defs#typing", channel: CHANNEL });
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(notifyWrite).not.toHaveBeenCalled();

		alice.close();
	});

	it("pulls the caller's own personal space without a subscription", async () => {
		const alice = connect("alice-token");

		await waitForOpen(alice);

		send(alice, {
			$type: "social.colibri.beta.sync.defs#wroteTo",
			space: preferencesSpace(ALICE),
		});

		await vi.waitFor(() =>
			expect(notifyWrite).toHaveBeenCalledWith(
				preferencesSpace(ALICE),
				ALICE,
				expect.objectContaining({ trigger: "clientHint" }),
			),
		);

		alice.close();
	});

	it("rate limits a client that floods write hints", async () => {
		const alice = connect("alice-token");

		await waitForOpen(alice);
		await subscribed(alice, CHANNEL);

		for (let sent = 0; sent < 25; sent += 1) {
			send(alice, { $type: "social.colibri.beta.sync.defs#wroteTo", space: CHANNEL });
		}

		expect(await nextFrameOfType(alice, "error")).toMatchObject({ error: "RateLimited" });
		expect(notifyWrite.mock.calls.length).toBeLessThanOrEqual(20);

		alice.close();
	});

	it("remembers which channel someone is looking at, and forgets it when they go", async () => {
		const ws = connect("alice-token");

		await waitForOpen(ws);
		await vi.waitFor(async () => expect(await viewingChannelOf(ALICE)).toBeNull());

		send(ws, { $type: "social.colibri.beta.sync.defs#viewChannel", channel: CHANNEL });
		await vi.waitFor(async () => expect(await viewingChannelOf(ALICE)).toBe(CHANNEL));

		ws.close();
		await vi.waitFor(async () => expect(await viewingChannelOf(ALICE)).toBeUndefined());
	});

	it("records activity frames on the connection and drops them when it closes", async () => {
		const ws = connect("alice-token");

		await waitForOpen(ws);
		await vi.waitFor(async () => expect(await activeUntilOf(ALICE)).toBeNull());

		send(ws, { $type: "social.colibri.beta.sync.defs#activity" });
		await vi.waitFor(async () => expect(await activeUntilOf(ALICE)).toEqual(expect.any(String)));

		ws.close();
		await vi.waitFor(async () => expect(await activeUntilOf(ALICE)).toBeUndefined());
	});

	it("clears the channel in view when the client names none", async () => {
		const ws = connect("alice-token");

		await waitForOpen(ws);

		send(ws, { $type: "social.colibri.beta.sync.defs#viewChannel", channel: CHANNEL });
		await vi.waitFor(async () => expect(await viewingChannelOf(ALICE)).toBe(CHANNEL));

		send(ws, { $type: "social.colibri.beta.sync.defs#viewChannel" });
		await vi.waitFor(async () => expect(await viewingChannelOf(ALICE)).toBeNull());

		ws.close();
	});

	it("hands a user's read cursors to every one of their sessions and nobody else", async () => {
		const phone = connect("alice-token");
		const desktop = connect("alice-token");
		const bob = connect("bob-token");

		await Promise.all([waitForOpen(phone), waitForOpen(desktop), waitForOpen(bob)]);

		events.publishToUser(
			ALICE,
			readCursorEvent(COMMUNITY, [{ channel: "3lkgeneral", cursor: "3lkaaaaaaaaa7" }]),
		);

		const expected = {
			$type: "social.colibri.beta.sync.defs#readCursorEvent",
			community: COMMUNITY,
			cursors: [{ channel: "3lkgeneral", cursor: "3lkaaaaaaaaa7" }],
		};

		expect(await nextFrameOfType(phone, "readCursorEvent")).toEqual(expected);
		expect(await nextFrameOfType(desktop, "readCursorEvent")).toEqual(expected);

		send(bob, { $type: "social.colibri.beta.sync.defs#heartbeat" });

		const seenByBob: Frame[] = [];

		for (;;) {
			const frame = await nextFrame(bob);

			if (frame.$type === "social.colibri.beta.sync.defs#ack") break;

			seenByBob.push(frame);
		}

		expect(seenByBob.map((frame) => frame.$type)).not.toContain(
			"social.colibri.beta.sync.defs#readCursorEvent",
		);

		phone.close();
		desktop.close();
		bob.close();
	});

	const subscribeToCommunity = async (token: string): Promise<WebSocket> => {
		const viewer = connect(token);

		await waitForOpen(viewer);

		send(viewer, {
			$type: "social.colibri.beta.sync.defs#subscribe",
			communities: [COMMUNITY],
		});

		await nextFrameOfType(viewer, "subscribed");

		return viewer;
	};

	const threadFrame = {
		$type: "social.colibri.beta.sync.defs#threadEvent",
		event: "update",
	};

	it("sends a frame to the other viewers when one of them fails", async () => {
		const alice = await subscribeToCommunity("alice-token");
		const bob = await subscribeToCommunity("bob-token");

		await events.publishToCommunityViewers(COMMUNITY, async (did) => {
			if (did === ALICE) throw new Error("no data for this viewer");

			return threadFrame;
		});

		expect(await nextFrameOfType(bob, "threadEvent")).toMatchObject({ event: "update" });
		expect(heldOfType(alice, "threadEvent")).toEqual([]);

		alice.close();
		bob.close();
	});

	it("sends no frame to a viewer who left while it was built", async () => {
		const viewer = await subscribeToCommunity("alice-token");

		await events.publishToCommunityViewers(COMMUNITY, async () => {
			send(viewer, {
				$type: "social.colibri.beta.sync.defs#unsubscribe",
				communities: [COMMUNITY],
			});

			await new Promise((resolve) => setTimeout(resolve, 100));

			return threadFrame;
		});

		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(heldOfType(viewer, "threadEvent")).toEqual([]);

		viewer.close();
	});
});
