import { type ActorAuthz, BASELINE_PERMISSIONS } from "@colibri-social/community";
import { COLLECTIONS, social } from "@colibri-social/lexicons";
import { nextTid } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	AUTHOR,
	COMMUNITY,
	closeThreadFixture,
	database,
	NOW,
	openThreadFixture,
	putThread,
	THREAD,
	threads,
} from "./thread-test-helpers.js";

beforeEach(openThreadFixture);
afterEach(closeThreadFixture);

describe("ThreadViews last message", () => {
	const READER = "did:plc:7fkdlwjqmzcuvvpjbztkrrrr";
	const LABELER = "did:plc:7fkdlwjqmzcuvvpjbztkllll";

	const reader = (): ActorAuthz => {
		return {
			community: COMMUNITY,
			actor: READER,
			member: { did: READER, roles: [], joinedAt: NOW, nickname: null },
			isOwner: false,
			isBanned: false,
			roles: [],
			baseline: BASELINE_PERMISSIONS,
		};
	};

	const postInThread = async (
		rkey: string,
		values: Partial<typeof database.tables.messages.$inferInsert> = {},
	) => {
		await database.db.insert(database.tables.messages).values({
			space: THREAD,
			author: AUTHOR,
			rkey,
			placement: rkey,
			community: COMMUNITY,
			text: "in the thread",
			createdAt: NOW,
			fromLegacyRepo: false,
			indexedAt: NOW,
			...values,
		});
	};

	beforeEach(async () => {
		await database.db.insert(database.tables.members).values({
			community: COMMUNITY,
			did: READER,
			roles: [],
			joinedAt: NOW,
		});
	});

	const asThreadView = (body: unknown): void => {
		const result = social.colibri.beta.thread.defs.threadView.safeValidate(body);

		if (!result.success) throw new Error(result.reason.message);
	};

	const lastMessage = async () => {
		return (await threads.view((await threads.row(THREAD))!, reader(), READER))?.lastMessage;
	};

	it("summarizes the latest message in the thread", async () => {
		await putThread();
		await postInThread(nextTid(), { text: "older" });

		const latest = nextTid();

		await postInThread(latest, { text: "newest", createdAt: "2026-08-24T00:00:00.000Z" });

		const view = await threads.view((await threads.row(THREAD))!, reader(), READER);

		asThreadView(view);

		expect(view?.lastMessage).toEqual({
			channel: THREAD,
			rkey: latest,
			author: AUTHOR,
			text: "newest",
			attachmentCount: 0,
			forward: false,
			createdAt: "2026-08-24T00:00:00.000Z",
		});
	});

	it("carries the remote author's profile when the latest message is bridged", async () => {
		await putThread();

		await postInThread(nextTid(), {
			author: COMMUNITY,
			bridged: {
				registration: "3lkbridgeaaaa",
				platform: "chat",
				remoteId: "alice-1",
				name: "Alice Elsewhere",
			},
		});

		const view = await threads.view((await threads.row(THREAD))!, reader(), READER);

		asThreadView(view);
		expect(view?.lastMessage?.author).toBe(COMMUNITY);

		expect(view?.lastMessage?.authorProfile).toMatchObject({
			did: COMMUNITY,
			displayName: "Alice Elsewhere",
			bridge: { registration: "3lkbridgeaaaa", platform: "chat", remoteId: "alice-1" },
		});
	});

	it("leaves lastMessage out of a thread with no messages", async () => {
		await putThread();

		const view = await threads.view((await threads.row(THREAD))!, reader(), READER);

		expect(view).not.toBeNull();
		expect(view?.lastMessage).toBeUndefined();
	});

	const withholdLatest = async () => {
		await putThread();

		await database.db
			.update(database.tables.communities)
			.set({ labelers: [LABELER] })
			.where(eq(database.tables.communities.did, COMMUNITY));

		const visible = nextTid();
		const hidden = nextTid();

		await postInThread(visible);
		await postInThread(hidden);

		await database.db.insert(database.tables.labels).values({
			space: THREAD,
			src: LABELER,
			rkey: nextTid(),
			subjectDid: AUTHOR,
			subjectCollection: COLLECTIONS.message,
			subjectRkey: hidden,
			val: "hidden",
			negated: false,
			createdAt: NOW,
		});

		return { visible, hidden };
	};

	it("checks withheld messages against the viewer's given permissions", async () => {
		const { hidden } = await withholdLatest();
		const moderator = { ...reader(), isOwner: true };
		const view = await threads.view((await threads.row(THREAD))!, moderator, READER);

		expect(view?.lastMessage?.rkey).toBe(hidden);
	});

	it("skips a withheld message for a moderator who hides them", async () => {
		const { visible } = await withholdLatest();
		const moderator = { ...reader(), isOwner: true };

		await database.db.insert(database.tables.spaceModerations).values({
			did: READER,
			community: COMMUNITY,
			hideModeratedMessages: true,
		});

		const view = await threads.view((await threads.row(THREAD))!, moderator, READER);

		expect(view?.lastMessage?.rkey).toBe(visible);
	});

	it("skips a withheld message", async () => {
		const { visible } = await withholdLatest();

		expect((await lastMessage())?.rkey).toBe(visible);
	});

	it("drops custom emoji the community's policy disallows", async () => {
		await putThread();

		await database.db
			.update(database.tables.communities)
			.set({ customEmoji: "none" })
			.where(eq(database.tables.communities.did, COMMUNITY));

		await postInThread(nextTid(), {
			text: ":kek:",
			facets: [
				{
					index: { byteStart: 0, byteEnd: 5 },
					features: [
						{
							$type: "social.colibri.beta.richtext.facet#customEmoji",
							uri: `at://${COMMUNITY}/blue.moji.collection.item/kek`,
						},
					],
				},
			],
		});

		const summary = await lastMessage();

		expect(summary?.text).toBe(":kek:");
		expect(summary).not.toHaveProperty("facets");
	});
});
