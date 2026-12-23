import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Secp256k1Keypair } from "@atproto/crypto";
import { ErrorFrame, MessageFrame } from "@atproto/xrpc-server";
import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { labelSigningBytes } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { LabelerStream } from "./labeler-stream.js";
import { type BlockedHostStore, createBlockedHostStore } from "./store.js";

type LabelInput = {
	uri: string;
	src?: string;
	val?: string;
	neg?: boolean;
	exp?: string;
	signer?: Secp256k1Keypair;
};

type StoredLabel = { id: number; sig: Uint8Array; [field: string]: unknown };

const LABELER = "did:plc:labeler";
const NOW = "2026-12-23T00:00:00.000Z";

let database: TestDatabase;
let store: BlockedHostStore;
let keypair: Secp256k1Keypair;
let server: Server;
let sockets: WebSocketServer;
let history: StoredLabel[];
let cursors: number[];
let stream: LabelerStream | undefined;

const issue = async (input: LabelInput): Promise<void> => {
	const { signer = keypair, ...fields } = input;

	const label = {
		ver: 1,
		src: LABELER,
		val: "blocked-pds",
		neg: false,
		cts: NOW,
		...fields,
	};

	const id = (history.at(-1)?.id ?? 0) + 1;
	const stored = { ...label, id, sig: await signer.sign(labelSigningBytes(label)) };

	history.push(stored);

	for (const socket of sockets.clients) send(socket, stored);
};

const send = (socket: Pick<WebSocket, "send">, label: StoredLabel): void => {
	const body = { seq: label.id, labels: [label as never] };

	socket.send(new MessageFrame(body, { type: "#labels" }).toBytes());
};

const active = () => {
	return store.active(LABELER, new Date(NOW));
};

const follow = (labelKeyFor = vi.fn(async (_did: string, _force?: boolean) => keypair.did())) => {
	const onChanged = vi.fn();
	const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
	const { port } = server.address() as AddressInfo;

	stream = new LabelerStream({
		labeler: LABELER,
		identity: { labelKeyFor, serviceEndpointFor: async () => `http://127.0.0.1:${port}` },
		store,
		isProtected: (host) => host === "own.example",
		log: log as never,
		onChanged,
		retryMinMs: 5,
	});

	stream.start();

	return { onChanged, log, labelKeyFor };
};

beforeEach(async () => {
	database = await openTestDatabase();
	store = createBlockedHostStore(database);
	keypair = await Secp256k1Keypair.create();
	history = [];
	cursors = [];

	server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://labeler");
		const after = Number(url.searchParams.get("cursor") ?? 0);
		const page = history.filter(({ id }) => id > after).slice(0, 2);

		response.setHeader("content-type", "application/json");

		response.end(
			JSON.stringify({
				...(page.length > 0 ? { cursor: String(page.at(-1)?.id) } : {}),
				labels: page.map(({ sig, ...label }) => ({
					...label,
					sig: { $bytes: Buffer.from(sig).toString("base64").replace(/=+$/, "") },
				})),
			}),
		);
	});

	sockets = new WebSocketServer({ server });

	sockets.on("connection", (socket, request) => {
		const url = new URL(request.url ?? "/", "http://labeler");
		const cursor = Number(url.searchParams.get("cursor"));

		cursors.push(cursor);

		if (cursor > (history.at(-1)?.id ?? 0)) {
			socket.send(new ErrorFrame({ error: "FutureCursor", message: "ahead" }).toBytes());
			socket.close(1008);

			return;
		}

		for (const label of history) if (label.id > cursor) send(socket, label);
	});

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
	await stream?.stop();
	stream = undefined;

	for (const socket of sockets.clients) socket.terminate();

	sockets.close();
	server.close();
	await database.destroy();
});

describe("following the labeler", () => {
	it("loads every page of existing labels, then follows new ones and negations", async () => {
		for (const host of ["a", "b", "c"]) await issue({ uri: `https://${host}.example` });

		const { onChanged } = follow();

		await vi.waitFor(() => expect(cursors).toEqual([3]));
		expect((await active()).sort()).toEqual(["a.example", "b.example", "c.example"]);

		await issue({ uri: "https://d.example" });
		await issue({ uri: "https://a.example", neg: true });

		await vi.waitFor(async () => {
			expect((await active()).sort()).toEqual(["b.example", "c.example", "d.example"]);
		});

		expect(onChanged).toHaveBeenCalledTimes(3);
		expect(await store.cursor(LABELER)).toBe(5);
	});

	it("resumes from the stored cursor", async () => {
		await issue({ uri: "https://a.example" });
		await issue({ uri: "https://b.example" });
		await store.apply(LABELER, [], 1);
		follow();

		await vi.waitFor(async () => expect(await active()).toEqual(["b.example"]));
		expect(cursors).toEqual([1]);
	});

	it("starts over from the current labels when its cursor is ahead of the labeler", async () => {
		const old = { host: "old.example", blocked: true, labeledAt: NOW, expiresAt: null };

		await store.apply(LABELER, [old], 99);
		await issue({ uri: "https://a.example" });
		follow();

		await vi.waitFor(async () => expect(await active()).toEqual(["a.example"]));
		await vi.waitFor(() => expect(cursors).toEqual([99, 1]));
	});

	it("ignores labels it can't trust or that name its own PDS", async () => {
		const stranger = await Secp256k1Keypair.create();
		const { log } = follow();

		await vi.waitFor(() => expect(cursors).toEqual([0]));
		await issue({ uri: "https://forged.example", signer: stranger });
		await issue({ uri: "https://other-src.example", src: "did:plc:other" });
		await issue({ uri: "https://spam.example", val: "spam" });
		await issue({ uri: "https://own.example" });
		await issue({ uri: "did:plc:alice" });
		await issue({ uri: "https://good.example" });

		await vi.waitFor(async () => expect(await active()).toEqual(["good.example"]));
		expect(log.error).toHaveBeenCalledOnce();
	});

	it("fetches the labeler's key again after a rotation", async () => {
		const retired = await Secp256k1Keypair.create();

		const { labelKeyFor } = follow(
			vi.fn(async (_did: string, force?: boolean) => (force ? keypair : retired).did()),
		);

		await issue({ uri: "https://a.example" });
		await vi.waitFor(async () => expect(await active()).toEqual(["a.example"]));
		expect(labelKeyFor).toHaveBeenCalledWith(LABELER, true);
	});

	it("honors the expiry of a label", async () => {
		await issue({ uri: "https://a.example", exp: "2026-12-24T00:00:00.000Z" });
		follow();

		await vi.waitFor(async () => expect(await active()).toEqual(["a.example"]));
		expect(await store.active(LABELER, new Date("2026-12-25T00:00:00.000Z"))).toEqual([]);
	});
});
