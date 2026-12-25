import { l } from "@atproto/lex-schema";
import { channelSpace, SPACE_TYPES, social } from "@colibri-social/lexicons";
import { nextTid } from "@colibri-social/space";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleListSummaries } from "../routes/channel.js";
import {
	ATTACHMENT_CID,
	AUTHOR_A,
	AUTHOR_B,
	COMMUNITY,
	closeChannelFixture,
	ctx,
	database,
	NOW,
	openChannelFixture,
	putLabel,
	putMessage,
	putMovedLabel,
	putThread,
	SPACE,
	THREAD,
	views,
} from "./channel-test-helpers.js";

beforeEach(openChannelFixture);
afterEach(closeChannelFixture);

describe("ChannelViews.summaries", () => {
	const VOICE = channelSpace(COMMUNITY, SPACE_TYPES.channelVoice, "3lkvoicetest00");
	const QUIET = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkquiettest00");
	const PRIVATE = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkprivatetest0");

	const putChannel = async (
		space: string,
		spaceType: string,
		skey: string,
		visibleToMembers: string[] = [],
	) => {
		await database.db.insert(database.tables.channels).values({
			space,
			community: COMMUNITY,
			spaceType,
			skey,
			name: skey,
			position: 1,
			visibleToMembers,
		});
	};

	const asListSummariesOutput = (body: unknown): void => {
		const { output } = l.getMain(social.colibri.beta.channel.listSummaries);
		const result = output.schema.safeValidate(body);

		if (!result.success) throw new Error(result.reason.message);
	};

	const summariesFor = async (did: string) => {
		return views.summaries(COMMUNITY, did, await ctx.loader.authz(COMMUNITY, did));
	};

	beforeEach(async () => {
		await database.db.insert(database.tables.members).values({
			community: COMMUNITY,
			did: AUTHOR_B,
			roles: [],
			joinedAt: NOW,
		});
	});

	it("summarizes the latest message of each readable text and voice channel", async () => {
		await putChannel(VOICE, SPACE_TYPES.channelVoice, "3lkvoicetest00");
		await putChannel(QUIET, SPACE_TYPES.channelText, "3lkquiettest00");
		await putChannel(PRIVATE, SPACE_TYPES.channelText, "3lkprivatetest0", [AUTHOR_A]);
		await putMessage(nextTid(), { text: "older" });

		const latest = nextTid();

		const blob = (mimeType: string) => {
			return {
				blob: { $type: "blob", ref: { $link: ATTACHMENT_CID }, mimeType, size: 10 },
			};
		};

		await putMessage(latest, {
			author: AUTHOR_B,
			text: "",
			attachments: [blob("video/mp4"), blob("application/pdf")],
			createdAt: "2026-08-24T00:00:00.000Z",
		});

		const voiceLatest = nextTid();

		await putMessage(voiceLatest, { space: VOICE, text: "brb" });
		await putMessage(nextTid(), { space: PRIVATE });

		const summaries = await summariesFor(AUTHOR_B);

		asListSummariesOutput({ summaries });

		expect(summaries).toEqual([
			{
				channel: SPACE,
				rkey: latest,
				author: AUTHOR_B,
				text: "",
				attachmentKind: "video",
				attachmentCount: 2,
				forward: false,
				createdAt: "2026-08-24T00:00:00.000Z",
			},
			{
				channel: VOICE,
				rkey: voiceLatest,
				author: AUTHOR_A,
				text: "brb",
				attachmentCount: 0,
				forward: false,
				createdAt: NOW,
			},
		]);
	});

	it("flags a forward and leaves attachmentKind out when there are no attachments", async () => {
		const rkey = nextTid();

		await putMessage(rkey, {
			text: "",
			forward: { source: { space: SPACE, did: AUTHOR_B, rkey: nextTid() }, text: "hi" },
		});

		const [summary] = await summariesFor(AUTHOR_B);

		expect(summary).toMatchObject({ rkey, forward: true, attachmentCount: 0 });
		expect(summary).not.toHaveProperty("attachmentKind");
	});

	it("reports a GIF upload as gif and other images as image", async () => {
		const blob = (mimeType: string) => {
			return {
				blob: { $type: "blob", ref: { $link: ATTACHMENT_CID }, mimeType, size: 10 },
			};
		};

		await putMessage(nextTid(), { text: "", attachments: [blob("image/gif")] });

		const [gif] = await summariesFor(AUTHOR_B);

		expect(gif).toMatchObject({ attachmentKind: "gif", attachmentCount: 1 });

		await putMessage(nextTid(), { text: "", attachments: [blob("image/png")] });

		const [image] = await summariesFor(AUTHOR_B);

		expect(image).toMatchObject({ attachmentKind: "image", attachmentCount: 1 });
	});

	it("carries the latest message's facets and drops custom emoji the policy disallows", async () => {
		const own = `at://${COMMUNITY}/blue.moji.collection.item/kek`;
		const foreign = "at://did:plc:otherspaceotherspaceother/blue.moji.collection.item/owl";

		const emoji = (byteStart: number, byteEnd: number, uri: string) => {
			return {
				index: { byteStart, byteEnd },
				features: [{ $type: "social.colibri.beta.richtext.facet#customEmoji", uri }],
			};
		};

		await putMessage(nextTid(), {
			text: "fine :kek: :owl:",
			facets: [emoji(5, 10, own), emoji(11, 16, foreign)],
		});

		const uris = async () => {
			const [summary] = await summariesFor(AUTHOR_B);

			return (summary?.facets ?? []).map(
				(facet) => (facet.features[0] as { uri?: string } | undefined)?.uri,
			);
		};

		expect(await uris()).toEqual([own, foreign]);

		await database.db
			.update(database.tables.communities)
			.set({ customEmoji: "local" })
			.where(eq(database.tables.communities.did, COMMUNITY));

		expect(await uris()).toEqual([own]);

		await database.db
			.update(database.tables.communities)
			.set({ customEmoji: "none" })
			.where(eq(database.tables.communities.did, COMMUNITY));

		const [summary] = await summariesFor(AUTHOR_B);

		expect(summary).not.toHaveProperty("facets");
	});

	it("carries the remote author's profile for a bridged latest message", async () => {
		(ctx.config as unknown as Record<string, unknown>).SIGNING_KEY = "11".repeat(32);

		await putMessage(nextTid(), {
			author: COMMUNITY,
			bridged: {
				registration: "3lkbridgeaaaa",
				platform: "chat",
				remoteId: "alice-1",
				name: "Alice Elsewhere",
				avatar: { $type: "blob", ref: { $link: ATTACHMENT_CID }, mimeType: "image/png", size: 1 },
			},
		});

		const summaries = await summariesFor(AUTHOR_B);

		asListSummariesOutput({ summaries });

		const [summary] = summaries;

		expect(summary?.author).toBe(COMMUNITY);

		expect(summary?.authorProfile).toMatchObject({
			did: COMMUNITY,
			displayName: "Alice Elsewhere",
			bridge: { registration: "3lkbridgeaaaa", platform: "chat", remoteId: "alice-1" },
		});

		const avatar = new URL(summary?.authorProfile?.avatar ?? "");

		expect(avatar.searchParams.get("space")).toBe(SPACE);
	});

	it("leaves authorProfile out for a message the community did not write", async () => {
		await putMessage(nextTid(), {
			bridged: {
				registration: "3lkbridgeaaaa",
				platform: "chat",
				remoteId: "mallory",
				name: "Not Really",
			},
		});

		const [summary] = await summariesFor(AUTHOR_B);

		expect(summary?.author).toBe(AUTHOR_A);
		expect(summary).not.toHaveProperty("authorProfile");
	});

	it("skips a withheld message, but shows it to its own author", async () => {
		const visible = nextTid();
		const hidden = nextTid();

		await putMessage(visible);
		await putMessage(hidden);
		await putLabel(hidden, "hidden");

		const [forMember] = await summariesFor(AUTHOR_B);

		expect(forMember?.rkey).toBe(visible);

		await database.db.insert(database.tables.members).values({
			community: COMMUNITY,
			did: AUTHOR_A,
			roles: [],
			joinedAt: NOW,
		});

		const [forAuthor] = await summariesFor(AUTHOR_A);

		expect(forAuthor?.rkey).toBe(hidden);
	});

	describe("for a moderator", () => {
		const ROLE = "3lkmoderator00";

		const hideEverywhere = (hideModeratedMessages: boolean) => {
			return database.db
				.insert(database.tables.actorSettings)
				.values({ did: AUTHOR_B, clientPreferences: { hideModeratedMessages } });
		};

		const hideInSpace = (hideModeratedMessages: boolean) => {
			return database.db
				.insert(database.tables.spaceModerations)
				.values({ did: AUTHOR_B, community: COMMUNITY, hideModeratedMessages });
		};

		const withholdLatest = async (author = AUTHOR_A) => {
			const visible = nextTid();
			const hidden = nextTid();

			await putMessage(visible);
			await putMessage(hidden, { author });
			await putLabel(hidden, "hidden", { subjectDid: author });

			return { visible, hidden };
		};

		const previewed = async () => {
			const [summary] = await summariesFor(AUTHOR_B);

			return summary?.rkey;
		};

		beforeEach(async () => {
			await database.db.insert(database.tables.roles).values({
				community: COMMUNITY,
				rkey: ROLE,
				name: "Moderator",
				position: 1,
				permissions: ["label.apply"],
				channelOverrides: [],
				protected: false,
			});

			await database.db
				.update(database.tables.members)
				.set({ roles: [ROLE] })
				.where(eq(database.tables.members.did, AUTHOR_B));
		});

		it("shows a withheld message by default", async () => {
			const { hidden } = await withholdLatest();

			expect(await previewed()).toBe(hidden);
		});

		it("skips a withheld message when they hide them everywhere", async () => {
			const { visible } = await withholdLatest();

			await hideEverywhere(true);

			expect(await previewed()).toBe(visible);
		});

		it("skips a withheld message when they hide them in this Space", async () => {
			const { visible } = await withholdLatest();

			await hideInSpace(true);

			expect(await previewed()).toBe(visible);
		});

		it("lets the Space setting win over the global one", async () => {
			const { hidden } = await withholdLatest();

			await hideEverywhere(true);
			await hideInSpace(false);

			expect(await previewed()).toBe(hidden);
		});

		it("still shows their own withheld message when they hide them", async () => {
			const { hidden } = await withholdLatest(AUTHOR_B);

			await hideEverywhere(true);

			expect(await previewed()).toBe(hidden);
		});
	});

	it("finds the latest visible message below a long run of withheld ones", async () => {
		const visible = nextTid();

		await putMessage(visible);

		for (let count = 0; count < 32; count += 1) {
			const hidden = nextTid();

			await putMessage(hidden);
			await putLabel(hidden, "hidden");
		}

		const [summary] = await summariesFor(AUTHOR_B);

		expect(summary?.rkey).toBe(visible);
	});

	it("leaves out a channel whose only message was moved away", async () => {
		const rkey = nextTid();

		await putMessage(rkey);
		await putThread();
		await putMovedLabel(rkey, THREAD, nextTid());

		expect(await summariesFor(AUTHOR_B)).toEqual([]);
	});

	it("shows a moved message under the channel it moved to, across several channels", async () => {
		const rkey = nextTid();

		await putChannel(QUIET, SPACE_TYPES.channelText, "3lkquiettest00");
		await putMessage(rkey);
		await putMovedLabel(rkey, QUIET, nextTid());

		const summaries = await summariesFor(AUTHOR_B);

		expect(summaries.map((summary) => [summary.channel, summary.rkey])).toEqual([[QUIET, rkey]]);
	});

	it("rejects a caller who is not a member", async () => {
		await expect(
			handleListSummaries(ctx, views, COMMUNITY, "did:plc:outsideroutsideroutsiderx"),
		).rejects.toMatchObject({ customErrorName: "Forbidden" });
	});

	it("rejects an unknown community", async () => {
		await expect(
			handleListSummaries(ctx, views, "did:plc:nocommunitynocommunitynoc", AUTHOR_B),
		).rejects.toMatchObject({ customErrorName: "CommunityNotFound" });
	});
});
