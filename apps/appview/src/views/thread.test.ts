import { type ActorAuthz, BASELINE_PERMISSIONS } from "@colibri-social/community";
import { nextTid } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	AUTHOR,
	authz,
	COMMUNITY,
	closeThreadFixture,
	database,
	NOW,
	openThreadFixture,
	putMessage,
	putThread,
	SPACE,
	THREAD,
	THREAD_SKEY,
	threads,
} from "./thread-test-helpers.js";

beforeEach(openThreadFixture);
afterEach(closeThreadFixture);

describe("ThreadViews anchor messages", () => {
	it("types the anchor message so the union it sits in accepts it", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putThread(rkey);

		const row = await threads.row(THREAD);

		const view = await threads.view(row!, authz(), AUTHOR, {
			anchorMessages: true,
		});

		expect(view?.anchorMessage?.$type).toBe("social.colibri.beta.channel.defs#messageView");
	});

	it("leaves the anchor message out when the message is gone", async () => {
		await putThread(nextTid());

		const row = await threads.row(THREAD);

		const view = await threads.view(row!, authz(), AUTHOR, {
			anchorMessages: true,
		});

		expect(view).not.toBeNull();
		expect(view?.anchorMessage).toBeUndefined();
	});

	it("leaves the anchor message out unless it is asked for", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putThread(rkey);

		const row = await threads.row(THREAD);
		const view = await threads.view(row!, authz(), AUTHOR);

		expect(view?.anchorMessage).toBeUndefined();
	});
});

describe("ThreadViews close and lock state", () => {
	const OPENER = "did:plc:7fkdlwjqmzcuvvpjbztkoooo";

	const member = (actor: string): ActorAuthz => {
		return {
			community: COMMUNITY,
			actor,
			member: { did: actor, roles: [], joinedAt: NOW, nickname: null },
			isOwner: false,
			isBanned: false,
			roles: [],
			baseline: BASELINE_PERMISSIONS,
		};
	};

	const putOpenedThread = async (values: { closedAt?: string; locked?: boolean } = {}) => {
		await database.db.insert(database.tables.threads).values({
			space: THREAD,
			community: COMMUNITY,
			channel: SPACE,
			skey: THREAD_SKEY,
			name: "side conversation",
			createdBy: OPENER,
			createdAt: NOW,
			visibleToRoles: [],
			visibleToMembers: [],
			lastActivityAt: NOW,
			indexedAt: NOW,
			...values,
		});
	};

	it("serves closedAt and locked", async () => {
		await putOpenedThread({ closedAt: NOW, locked: true });

		const view = await threads.view((await threads.row(THREAD))!, member(OPENER), OPENER);

		expect(view?.closedAt).toBe(NOW);
		expect(view?.locked).toBe(true);
	});

	it("leaves closedAt and locked out of an open thread", async () => {
		await putOpenedThread();

		const view = await threads.view((await threads.row(THREAD))!, member(OPENER), OPENER);

		expect(view?.closedAt).toBeUndefined();
		expect(view?.locked).toBeUndefined();
	});

	it("gives the opener edit, close and delete rights", async () => {
		await putOpenedThread();

		const view = await threads.view((await threads.row(THREAD))!, member(OPENER), OPENER);

		expect(view?.viewer).toMatchObject({
			canManage: false,
			canEdit: true,
			canClose: true,
			canDelete: true,
			canLock: false,
			canPost: true,
		});
	});

	it("gives another member no management rights", async () => {
		await putOpenedThread();

		const view = await threads.view((await threads.row(THREAD))!, member(AUTHOR), AUTHOR);

		expect(view?.viewer).toMatchObject({
			canEdit: false,
			canClose: false,
			canDelete: false,
			canLock: false,
		});
	});

	it("stops the opener posting in or closing a locked thread", async () => {
		await putOpenedThread({ locked: true });

		const view = await threads.view((await threads.row(THREAD))!, member(OPENER), OPENER);

		expect(view?.viewer).toMatchObject({ canPost: false, canClose: false, canDelete: true });
	});

	it("stops a member posting in a thread of a read-only channel", async () => {
		await database.db
			.update(database.tables.channels)
			.set({ ownerOnly: true })
			.where(eq(database.tables.channels.space, SPACE));

		await putOpenedThread();

		const view = await threads.view((await threads.row(THREAD))!, member(OPENER), OPENER);

		expect(view?.viewer).toMatchObject({ canRead: true, canPost: false });
	});

	it("stops a member posting in a thread of a channel its category makes read-only", async () => {
		await database.db.insert(database.tables.categories).values({
			community: COMMUNITY,
			rkey: "3lkcategory0000",
			name: "announcements",
			ownerOnly: true,
		});

		await database.db
			.update(database.tables.channels)
			.set({ category: "3lkcategory0000" })
			.where(eq(database.tables.channels.space, SPACE));

		await putOpenedThread();

		const view = await threads.view((await threads.row(THREAD))!, member(OPENER), OPENER);

		expect(view?.viewer).toMatchObject({ canRead: true, canPost: false });
	});
});

describe("ThreadViews read cursors", () => {
	it("serves the viewer's cursor for this community and ignores one with the same key elsewhere", async () => {
		const cursor = nextTid();

		await putThread();

		await database.db.insert(database.tables.readCursors).values({
			did: AUTHOR,
			community: "did:plc:othercommunitysharedskey",
			channel: THREAD_SKEY,
			cursor,
		});

		const unread = await threads.view((await threads.row(THREAD))!, authz(), AUTHOR);

		expect(unread?.viewer.cursor).toBeUndefined();

		await database.db.insert(database.tables.readCursors).values({
			did: AUTHOR,
			community: COMMUNITY,
			channel: THREAD_SKEY,
			cursor,
		});

		const read = await threads.view((await threads.row(THREAD))!, authz(), AUTHOR);

		expect(read?.viewer.cursor).toBe(cursor);
	});
});
