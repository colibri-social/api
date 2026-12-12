import type { ListMessagesOptions, MessageView } from "../client.js";
import type {
	MemberStanding,
	OpenChannelContent,
	OpenChannelInfo,
	OpenChannelMessage,
	OpenHistoryRequest,
} from "../connector.js";
import { ExpiringCache, outboundAttachments, outboundEmbeds } from "../open.js";
import { colibriToMarkdown } from "../text.js";
import type { BridgeCore } from "./core.js";
import type { OpenChannels } from "./open-channels.js";
import { colibriAuthor } from "./richtext.js";
import type { MemberRef, OpenTarget } from "./types.js";

const MEMBER_CACHE_CAPACITY = 1000;
const MEMBER_CACHE_TTL_MS = 60_000;
const OPEN_HISTORY_LIMIT = 50;
const MAX_OPEN_HISTORY_LIMIT = 100;
const OPEN_MESSAGE_WINDOW = 9;

const olderThan = (messages: ReadonlyArray<MessageView>, rkey: string): MessageView[] => {
	const index = messages.findIndex((message) => message.rkey === rkey);

	return index >= 0 ? messages.slice(index + 1) : messages.filter((message) => message.rkey < rkey);
};

export class OpenReads {
	private readonly members = new ExpiringCache<MemberStanding>(
		MEMBER_CACHE_CAPACITY,
		MEMBER_CACHE_TTL_MS,
	);

	constructor(
		private readonly core: BridgeCore,
		private readonly channels: OpenChannels,
	) {}

	async member(ref: MemberRef): Promise<MemberStanding> {
		const key = `${ref.community} ${ref.did} ${ref.channel}`;
		const cached = this.members.get(key);

		if (cached) return cached;

		try {
			const standing = await this.core.options.client.getMember({
				community: ref.community,
				registration: ref.registration,
				did: ref.did,
				channel: ref.channel,
			});

			this.members.set(key, standing);

			return standing;
		} catch (error) {
			this.core.log.warn(
				{
					registration: ref.registration,
					channel: ref.channel,
					did: ref.did,
					error: error instanceof Error ? error.message : String(error),
				},
				"bridge.member.failed",
			);

			return { did: ref.did, member: false, owner: false, roles: [], permissions: [] };
		}
	}

	async message(target: OpenTarget, message: MessageView): Promise<OpenChannelMessage> {
		return {
			...this.channels.ref(target),
			did: message.author.did,
			rkey: message.rkey,
			...(await this.content(target, message)),
		};
	}

	async lookup(ref: OpenChannelInfo): Promise<OpenChannelMessage | null> {
		const core = this.core;
		const target = await this.channels.resolve(ref);

		const { messages } = await core.retrying(
			() =>
				core.options.client.listMessages(target.thread ?? target.channel, {
					around: ref.rkey,
					limit: OPEN_MESSAGE_WINDOW,
				}),
			core.emitRetries,
		);

		const found = messages.find(
			(message) => message.rkey === ref.rkey && message.author.did === ref.did,
		);

		return found ? this.message(target, found) : null;
	}

	async history(request: OpenHistoryRequest): Promise<OpenChannelMessage[]> {
		const core = this.core;
		const target = await this.channels.resolve(request);
		const space = target.thread ?? target.channel;

		const limit = Math.min(
			Math.max(request.limit ?? OPEN_HISTORY_LIMIT, 1),
			MAX_OPEN_HISTORY_LIMIT,
		);

		const list = (options: ListMessagesOptions) => {
			return core.retrying(
				() => core.options.client.listMessages(space, options),
				core.emitRetries,
			);
		};

		const before = request.before;
		let page = await list(before ? { around: before, limit } : { limit });
		const collected = before ? olderThan(page.messages, before) : [...page.messages];

		while (collected.length < limit && page.cursor && page.messages.length > 0) {
			const cursor = page.cursor;

			page = await list({ cursor, limit: limit - collected.length });
			collected.push(...page.messages);
		}

		const built: OpenChannelMessage[] = [];

		for (const message of collected.slice(0, limit)) {
			built.push(await this.message(target, message));
		}

		return built;
	}

	private async content(target: OpenTarget, message: MessageView): Promise<OpenChannelContent> {
		const standing = await this.member({
			community: target.community,
			registration: target.registration,
			channel: target.channel,
			did: message.author.did,
		});

		const parent = message.parent as { author?: { did?: string }; rkey?: string } | undefined;
		const forward = message.forward;

		return {
			author: { ...colibriAuthor(message.author), standing },
			markdown: colibriToMarkdown(message.text, message.facets ?? []),
			...(parent?.author?.did && parent.rkey
				? { replyTo: { did: parent.author.did, rkey: parent.rkey } }
				: {}),
			attachments: outboundAttachments(message.attachments),
			embeds: outboundEmbeds(message),
			...(forward
				? {
						forward: {
							markdown: colibriToMarkdown(forward.text, forward.facets ?? []),
							attachments: outboundAttachments(forward.attachments),
							source: {
								channel: forward.source.space,
								did: forward.source.did,
								rkey: forward.source.rkey,
							},
						},
					}
				: {}),
			createdAt: message.createdAt,
			...(message.updatedAt ? { updatedAt: message.updatedAt } : {}),
		};
	}
}
