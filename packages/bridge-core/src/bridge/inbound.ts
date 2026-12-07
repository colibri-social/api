import { ColibriRequestError } from "../client.js";
import type { InboundEvent, RemoteAuthor } from "../connector.js";
import { markdownToColibri } from "../text.js";
import type { AvatarSync } from "./avatars.js";
import type { BridgeCore } from "./core.js";
import type { InboundThreads } from "./inbound-threads.js";
import { colibriRecordKey, parseColibriRecordKey } from "./keys.js";
import type { MessagePreparer } from "./prepare.js";
import { linkResolver, resolver } from "./richtext.js";
import type { Portal } from "./types.js";

type InboundMessageEvent = Extract<InboundEvent, { type: "message" }>;

const unlessGone = async (work: Promise<void>): Promise<void> => {
	try {
		await work;
	} catch (error) {
		if (error instanceof ColibriRequestError && error.error === "RecordNotFound") return;

		throw error;
	}
};

export class Inbound {
	constructor(
		private readonly core: BridgeCore,
		private readonly avatars: AvatarSync,
		private readonly threads: InboundThreads,
		private readonly preparer: MessagePreparer,
	) {}

	async handle(parent: Portal, event: InboundEvent): Promise<void> {
		switch (event.type) {
			case "threadCreate":
				await this.threads.ensure(parent, event, event.author);

				return;
			case "threadUpdate":
				await this.threads.update(parent, event.id, event.name);

				return;
			case "threadDelete":
				await this.threads.delete(parent, event.id);

				return;
			case "roomsChanged":
			case "spaceLeft":
				return;
			default:
				break;
		}

		const thread = event.type === "message" ? event.thread : undefined;
		const remoteThread = thread?.id ?? event.remoteThread;

		const portal = !remoteThread
			? parent
			: thread && event.type === "message"
				? await this.threads.ensure(parent, thread, event.author)
				: await this.threads.known(parent, remoteThread);

		if (!portal) return;

		switch (event.type) {
			case "message":
				await this.message(portal, event);

				return;
			case "messageEdit":
				await this.edit(portal, event.id, event.markdown);

				return;
			case "messageDelete":
				await this.delete(portal, event.id);

				return;
			case "reactionAdd":
				await this.reactionAdd(portal, event.messageId, event.author, event.emoji);

				return;
			case "reactionRemove":
				await this.reactionRemove(portal, event.messageId, event.authorId, event.emoji);

				return;
			default:
				return;
		}
	}

	private async message(portal: Portal, event: InboundMessageEvent): Promise<void> {
		const core = this.core;

		const existing = await core.store.byRemote({
			registration: core.mappingRegistration(portal),
			kind: "message",
			remoteId: event.id,
		});

		if (existing) return;

		const message = await this.preparer.prepare(portal, event);

		if (!message) return;

		const { rkey, avatarDropped } = await core.options.client.postMessage({
			...core.ref(portal),
			channel: portal.channel,
			...message,
			remoteMessage: event.id,
			...(event.createdAt ? { createdAt: event.createdAt } : {}),
		});

		if (avatarDropped) await this.avatars.forgetAvatar(portal, message.author.id);

		await this.preparer.mapMessage(portal, event.id, rkey);
	}

	private async edit(portal: Portal, id: string, markdown: string): Promise<void> {
		const core = this.core;

		const mapping = await core.store.byRemote({
			registration: core.mappingRegistration(portal),
			kind: "message",
			remoteId: id,
		});

		const target = mapping?.origin === "remote" ? parseColibriRecordKey(mapping.rkey) : null;

		if (!target) return;

		const { text, facets } = markdownToColibri(
			markdown,
			resolver(portal),
			linkResolver(portal.community),
		);

		await core.options.client.editMessage({
			...core.ref(portal),
			channel: portal.channel,
			rkey: target.rkey,
			text,
			...(facets.length > 0 ? { facets } : {}),
		});
	}

	private async delete(portal: Portal, id: string): Promise<void> {
		const core = this.core;
		const registration = core.mappingRegistration(portal);

		const mapping = await core.store.byRemote({
			registration,
			kind: "message",
			remoteId: id,
		});

		if (!mapping) return;

		const target = parseColibriRecordKey(mapping.rkey);
		const mirrored = target?.did === portal.community;

		if (mapping.origin === "remote" && target) {
			await unlessGone(
				core.options.client.deleteMessage({
					...core.ref(portal),
					channel: portal.channel,
					rkey: target.rkey,
				}),
			);
		}

		if (mapping.origin === "colibri" && target && !mirrored && portal.mirrorModeration) {
			await unlessGone(
				core.options.client.hideMessage({
					...core.ref(portal),
					channel: portal.channel,
					subject: { did: target.did, rkey: target.rkey },
					reason: `Removed by a moderator on ${core.platform}`,
				}),
			);
		}

		await core.store.remove({ registration, kind: "message", rkey: mapping.rkey });
	}

	private async reactionAdd(
		portal: Portal,
		messageId: string,
		author: RemoteAuthor,
		emoji: string,
	): Promise<void> {
		const core = this.core;
		const registration = core.mappingRegistration(portal);

		const message = await core.store.byRemote({
			registration,
			kind: "message",
			remoteId: messageId,
		});

		const target = message ? parseColibriRecordKey(message.rkey) : null;

		if (!target) return;

		const remoteId = `${messageId} ${author.id} ${emoji}`;

		if (await core.store.byRemote({ registration, kind: "reaction", remoteId })) return;

		let rkey: string;

		try {
			({ rkey } = await core.options.client.addReaction({
				...core.ref(portal),
				channel: portal.channel,
				author: { id: author.id, name: author.name },
				target: { did: target.did, rkey: target.rkey },
				emoji,
			}));
		} catch (error) {
			if (error instanceof ColibriRequestError && error.error === "AlreadyReacted") return;

			throw error;
		}

		await core.store.put({
			registration,
			channel: portal.channel,
			kind: "reaction",
			remoteId,
			rkey: colibriRecordKey({ channel: portal.channel, did: portal.community, rkey }),
			origin: "remote",
		});
	}

	private async reactionRemove(
		portal: Portal,
		messageId: string,
		authorId: string,
		emoji: string,
	): Promise<void> {
		const core = this.core;
		const registration = core.mappingRegistration(portal);

		const mapping = await core.store.byRemote({
			registration,
			kind: "reaction",
			remoteId: `${messageId} ${authorId} ${emoji}`,
		});

		const target = mapping ? parseColibriRecordKey(mapping.rkey) : null;

		if (!mapping || !target) return;

		await core.options.client.removeReaction({
			...core.ref(portal),
			channel: portal.channel,
			rkey: target.rkey,
		});

		await core.store.remove({ registration, kind: "reaction", rkey: mapping.rkey });
	}
}
