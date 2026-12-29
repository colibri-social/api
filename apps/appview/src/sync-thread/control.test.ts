import { MessageChannel, type MessagePort } from "node:worker_threads";
import { isCid, parseCid } from "@atproto/lex-data";
import type { RepoChange } from "@colibri-social/space-sync";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncControl } from "../sync-control.js";
import { syncControlHandlers, syncControlOver } from "./control.js";
import { createThreadLink, type ThreadLink } from "./link.js";

type Attachment = { blob: { ref: unknown } };

const SPACE = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkchan";
const ALICE = "did:plc:alice";
const CID = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";

const log = { warn: vi.fn() };

let port: MessagePort;
let link: ThreadLink<SyncControl>;
let control: SyncControl;
let calls: Array<[string, ...unknown[]]>;

const recorder = (): SyncControl => {
	const record = (name: string) => {
		return (...args: unknown[]) => void calls.push([name, ...args]);
	};

	return {
		notifyWrite: record("notifyWrite"),
		notifyHostWrite: async (...args) => record("notifyHostWrite")(...args),
		notifyRepoRemoved: record("notifyRepoRemoved"),
		notifySpaceDeleted: record("notifySpaceDeleted"),
		confirmSpaceDeleted: record("confirmSpaceDeleted"),
		renewLapsedRegistration: async (...args) => record("renewLapsedRegistration")(...args),
		sweepNewSpace: record("sweepNewSpace"),
		wake: record("wake"),
		identityChanged: record("identityChanged"),
		publish: record("publish"),
	};
};

beforeEach(() => {
	const { port1, port2 } = new MessageChannel();

	port = port1;
	calls = [];
	createThreadLink(port2, syncControlHandlers(recorder()), log as never);
	link = createThreadLink<SyncControl>(port1, {}, log as never);
	control = syncControlOver(link);
});

afterEach(() => {
	link.close();
	port.close();
});

describe("sync control across threads", () => {
	it("passes every call on with its arguments and in order", async () => {
		const hint = { rev: "3rev1", trigger: "notify", notifiedAt: 1 } as const;

		control.notifyWrite(SPACE, ALICE, hint);
		control.notifyRepoRemoved(SPACE, ALICE, { spaceRev: "3rev2" });
		control.notifySpaceDeleted(SPACE);
		control.confirmSpaceDeleted(SPACE);
		void control.renewLapsedRegistration(SPACE, "3rev3");
		control.sweepNewSpace(SPACE);
		control.wake(SPACE);
		control.identityChanged(ALICE);
		await control.notifyHostWrite(SPACE, ALICE, hint);

		expect(calls).toEqual([
			["notifyWrite", SPACE, ALICE, hint],
			["notifyRepoRemoved", SPACE, ALICE, { spaceRev: "3rev2" }],
			["notifySpaceDeleted", SPACE],
			["confirmSpaceDeleted", SPACE],
			["renewLapsedRegistration", SPACE, "3rev3"],
			["sweepNewSpace", SPACE],
			["wake", SPACE],
			["identityChanged", ALICE],
			["notifyHostWrite", SPACE, ALICE, hint],
		]);
	});

	it("restores the CIDs in a published change", async () => {
		const change: RepoChange = {
			space: SPACE,
			author: ALICE,
			puts: [
				{
					collection: "social.colibri.beta.message",
					rkey: "3lkmsg",
					cid: CID,
					value: {
						text: "hi",
						attachments: [{ blob: { $type: "blob", ref: parseCid(CID) } }],
					},
				},
			],
			deletes: [],
		};

		control.publish(change);

		await vi.waitFor(() => expect(calls).toHaveLength(1));

		const received = calls[0]?.[1] as RepoChange;
		const value = received.puts[0]?.value as { text: string; attachments: Attachment[] };
		const ref = value.attachments[0]?.blob.ref;

		expect(isCid(ref)).toBe(true);
		expect(String(ref)).toBe(CID);
		expect(value.text).toBe("hi");
	});
});
