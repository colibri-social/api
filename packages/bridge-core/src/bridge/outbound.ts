import type { MessageView, ThreadView } from "../client.js";
import {
	canDelete,
	canEdit,
	canModerate,
	canReact,
	canRelay,
	canThread,
	type OutboundForward,
} from "../connector.js";
import type { ServerFrame } from "../events.js";
import { outboundAttachments, outboundEmbeds } from "../open.js";
import { colibriToMarkdown } from "../text.js";
import type { BridgeCore } from "./core.js";
import { colibriRecordKey } from "./keys.js";
import { colibriAuthor, referrer } from "./richtext.js";
import type { OutboundSource, Portal } from "./types.js";

type EchoAuthor = { did: string; bridgeRegistration?: string };

type RecordRef = { did: string; rkey: string };

const LIVE_CREATE_WINDOW_MS = 24 * 60 * 60 * 1000;

const staleCreate = (createdAt: string): boolean => {
	const created = Date.parse(createdAt);

	return Number.isFinite(created) && Date.now() - created > LIVE_CREATE_WINDOW_MS;
};

export class Outbound {
	constructor(private readonly core: BridgeCore) {}

	async message(
		portal: Portal,
		message: MessageView,
		source: OutboundSource = "backlog",
	): Promise<void> {
		const core = this.core;
		const connector = core.options.connector;

		if (!canRelay(connector)) return;

		if (
			this.isOwnEcho(portal, {
				did: message.author.did,
				bridgeRegistration: message.author.bridge?.registration,
			})
		) {
			return;
		}

		const registration = core.mappingRegistration(portal);

		const key = colibriRecordKey({
			channel: portal.channel,
			did: message.author.did,
			rkey: message.rkey,
		});

		const existing = await core.store.byColibri({
			registration,
			kind: "message",
			rkey: key,
		});

		const author = colibriAuthor(message.author);
		const markdown = colibriToMarkdown(message.text, message.facets ?? [], referrer(portal));
		const embeds = outboundEmbeds(message);

		if (existing) {
			if (!message.updatedAt || existing.origin !== "colibri") return;
			if (!canEdit(connector)) return;

			await connector.editMessage({
				...core.location(portal),
				id: existing.remoteId,
				author,
				markdown,
				embeds,
			});

			return;
		}

		if (source === "update") return;

		if (source === "live" && staleCreate(message.createdAt)) {
			core.log.info(
				{ channel: portal.channel, did: message.author.did, rkey: message.rkey },
				"bridge.staleCreateSkipped",
			);

			return;
		}

		const parent = message.parent as { author?: { did?: string }; rkey?: string } | undefined;

		const replyMapping =
			parent?.author?.did && parent.rkey
				? await core.store.byColibri({
						registration,
						kind: "message",
						rkey: colibriRecordKey({
							channel: portal.channel,
							did: parent.author.did,
							rkey: parent.rkey,
						}),
					})
				: null;

		const forward = message.forward ? await this.forward(portal, message.forward) : null;

		const remoteId = await connector.sendMessage({
			...core.location(portal),
			author,
			markdown,
			...(replyMapping ? { replyTo: replyMapping.remoteId } : {}),
			attachments: outboundAttachments(message.attachments),
			embeds,
			...(forward ? { forward } : {}),
		});

		await core.store.put({
			registration,
			channel: portal.channel,
			kind: "message",
			remoteId,
			rkey: key,
			origin: "colibri",
		});
	}

	async delete(portal: Portal, subject: RecordRef): Promise<void> {
		const core = this.core;
		const registration = core.mappingRegistration(portal);
		const key = colibriRecordKey({ channel: portal.channel, ...subject });

		const mapping = await core.store.byColibri({
			registration,
			kind: "message",
			rkey: key,
		});

		if (!mapping) return;

		if (mapping.origin === "colibri" && canDelete(core.options.connector)) {
			await core.options.connector.deleteMessage({
				...core.location(portal),
				id: mapping.remoteId,
			});
		}

		await core.store.remove({ registration, kind: "message", rkey: key });
	}

	async hide(portal: Portal, subject: RecordRef): Promise<void> {
		const core = this.core;
		const registration = core.mappingRegistration(portal);
		const key = colibriRecordKey({ channel: portal.channel, ...subject });

		const mapping = await core.store.byColibri({
			registration,
			kind: "message",
			rkey: key,
		});

		if (!mapping) return;

		const connector = core.options.connector;
		const target = { ...core.location(portal), id: mapping.remoteId };

		if (mapping.origin === "colibri") {
			if (!canDelete(connector)) return;

			await connector.deleteMessage(target);
		} else {
			if (!portal.mirrorModeration || !canModerate(connector)) return;

			await connector.removeMessage(target);
		}

		await core.store.remove({ registration, kind: "message", rkey: key });
	}

	async thread(parent: Portal, thread: ThreadView): Promise<void> {
		const core = this.core;
		const connector = core.options.connector;

		if (!canThread(connector)) return;

		const registration = core.mappingRegistration(parent);

		const mapping = await core.store.byColibri({
			registration,
			kind: "thread",
			rkey: thread.space,
		});

		if (mapping) {
			await connector.renameThread({
				...core.location(parent),
				remoteThread: mapping.remoteId,
				id: mapping.remoteId,
				name: thread.name,
			});

			return;
		}

		if (thread.private) return;

		const anchor =
			thread.anchor && thread.anchor.space === parent.channel
				? await core.store.byColibri({
						registration,
						kind: "message",
						rkey: colibriRecordKey({
							channel: parent.channel,
							did: thread.anchor.did,
							rkey: thread.anchor.rkey,
						}),
					})
				: null;

		const id = await connector.createThread({
			...core.location(parent),
			name: thread.name,
			...(anchor ? { anchor: anchor.remoteId } : {}),
		});

		await core.store.put({
			registration,
			channel: parent.channel,
			kind: "thread",
			remoteId: id,
			rkey: thread.space,
			origin: "colibri",
		});

		const portal = core.addThread(parent, thread.space, id);

		const earlier = await core.options.client
			.listMessages(thread.space, { reverse: true })
			.then((page) => page.messages)
			.catch((error) => {
				core.log.warn(
					{ thread: thread.space, error: String(error) },
					"bridge.thread.backlogFailed",
				);

				return [];
			});

		for (const message of earlier) await this.message(portal, message);
	}

	async threadDelete(space: string, portal: Portal): Promise<void> {
		const core = this.core;
		const registration = core.mappingRegistration(portal);

		const mapping = await core.store.byColibri({
			registration,
			kind: "thread",
			rkey: space,
		});

		if (!mapping) return;

		if (canThread(core.options.connector)) {
			await core.options.connector.archiveThread({
				...core.location(portal),
				id: mapping.remoteId,
			});
		}

		await core.store.remove({ registration, kind: "thread", rkey: space });
		core.dropThread(space, portal);
	}

	async reaction(portal: Portal, frame: ServerFrame): Promise<void> {
		const core = this.core;
		const connector = core.options.connector;

		if (!canReact(connector)) return;

		const actor = frame.actor as string;
		const bridged = frame.bridged as { registration?: string; remoteId?: string } | undefined;

		if (this.isOwnEcho(portal, { did: actor, bridgeRegistration: bridged?.registration })) return;

		const target = frame.target as RecordRef;
		const emoji = frame.emoji as string;
		const registration = core.mappingRegistration(portal);

		const message = await core.store.byColibri({
			registration,
			kind: "message",
			rkey: colibriRecordKey({ channel: portal.channel, ...target }),
		});

		if (!message) return;

		const reactionKey = `${registration} ${message.remoteId} ${emoji}`;
		const reactor = bridged?.remoteId ? `${actor} ${bridged.remoteId}` : actor;

		const reaction = {
			...core.location(portal),
			messageId: message.remoteId,
			emoji,
		};

		if (frame.event === "delete") {
			if ((await core.store.removeReactor(reactionKey, reactor)) === 0) {
				await connector.removeReaction(reaction);
			}

			return;
		}

		if ((await core.store.addReactor(reactionKey, reactor)) === 1) {
			await connector.addReaction(reaction);
		}
	}

	private async forward(
		portal: Portal,
		forward: NonNullable<MessageView["forward"]>,
	): Promise<OutboundForward> {
		const core = this.core;
		const source = forward.source;

		const mapping = await core.store.byColibri({
			registration: core.mappingRegistration(portal),
			kind: "message",
			rkey: colibriRecordKey({ channel: source.space, did: source.did, rkey: source.rkey }),
		});

		const sourcePortal = mapping
			? core.portalsFor(source.space).find((held) => held.registration === portal.registration)
			: undefined;

		return {
			markdown: colibriToMarkdown(forward.text, forward.facets ?? [], referrer(portal)),
			...(mapping && sourcePortal
				? { source: { ...core.location(sourcePortal), id: mapping.remoteId } }
				: {}),
			attachments: outboundAttachments(forward.attachments),
		};
	}

	private isOwnEcho(portal: Portal, author: EchoAuthor): boolean {
		return author.did === portal.community && author.bridgeRegistration === portal.registration;
	}
}
