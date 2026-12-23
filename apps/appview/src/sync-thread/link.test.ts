import { MessageChannel, type MessagePort } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createThreadLink, type ThreadLink } from "./link.js";

type Remote = {
	add: (a: number, b: number) => number;
	note: (text: string) => void;
	fail: () => Promise<void>;
	never: () => Promise<void>;
};

const TIMEOUT_MS = 1_000;

let near: MessagePort;
let far: MessagePort;
let notes: string[];
let warn: ReturnType<typeof vi.fn>;
let link: ThreadLink<Remote>;

const handlers: Remote = {
	add: (a, b) => a + b,
	note: (text) => void notes.push(text),
	fail: async () => {
		throw new Error("no luck");
	},
	never: () => new Promise(() => {}),
};

beforeEach(() => {
	({ port1: near, port2: far } = new MessageChannel());
	notes = [];
	warn = vi.fn();
	link = createThreadLink<Remote>(near, {}, { warn } as never);
});

afterEach(() => {
	link.close();
	near.close();
});

const startFarSide = () => {
	return createThreadLink(far, handlers, { warn } as never);
};

describe("a link between two threads", () => {
	it("answers a request", async () => {
		startFarSide();

		expect(await link.request("add", [2, 3], TIMEOUT_MS)).toBe(5);
	});

	it("keeps answers apart when several requests are open", async () => {
		startFarSide();

		const sums = [1, 2, 3].map((value) => link.request("add", [value, 10], TIMEOUT_MS));

		expect(await Promise.all(sums)).toEqual([11, 12, 13]);
	});

	it("delivers messages in order, even those sent before the other side is ready", async () => {
		link.send("note", "first");
		link.send("note", "second");
		await new Promise((resolve) => setImmediate(resolve));

		expect(notes).toEqual([]);

		startFarSide();
		link.send("note", "third");
		await link.request("add", [0, 0], TIMEOUT_MS);

		expect(notes).toEqual(["first", "second", "third"]);
	});

	it("passes on why a request failed", async () => {
		startFarSide();

		await expect(link.request("fail", [], TIMEOUT_MS)).rejects.toThrow("no luck");
	});

	it("gives up on a request without an answer", async () => {
		startFarSide();

		await expect(link.request("never", [], 20)).rejects.toThrow("no answer within 20 ms");
	});

	it("logs a message that the other side couldn't handle", async () => {
		startFarSide();
		link.send("fail");

		await vi.waitFor(() =>
			expect(warn).toHaveBeenCalledWith(
				{ call: "fail", err: expect.objectContaining({ message: "no luck" }) },
				"threadLink.callFailed",
			),
		);
	});

	it("refuses calls that the other side doesn't offer", async () => {
		startFarSide();

		await expect(link.request("toString" as "add", [1, 1], TIMEOUT_MS)).rejects.toThrow(
			"unknown call toString",
		);
	});

	it("logs a value that can't be sent and keeps working", async () => {
		startFarSide();
		link.send("note", (() => {}) as unknown as string);

		expect(warn).toHaveBeenCalledWith(
			expect.objectContaining({ call: "note" }),
			"threadLink.sendFailed",
		);

		expect(await link.request("add", [1, 1], TIMEOUT_MS)).toBe(2);
	});

	it("rejects open and new requests once it's closed", async () => {
		startFarSide();

		const open = link.request("never", [], TIMEOUT_MS);

		link.close();

		await expect(open).rejects.toThrow("the link closed");
		await expect(link.request("add", [1, 1], TIMEOUT_MS)).rejects.toThrow("the link closed");
	});
});
