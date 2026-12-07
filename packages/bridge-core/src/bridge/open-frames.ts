import type { MessageView, ThreadView } from "../client.js";
import {
	canOpen,
	canOpenDelete,
	canOpenEdit,
	canOpenModerate,
	canOpenReact,
	canOpenThread,
	type MessageRef,
} from "../connector.js";
import type { ServerFrame } from "../events.js";
import type { BridgeCore } from "./core.js";
import type { OpenChannels } from "./open-channels.js";
import type { OpenReads } from "./open-reads.js";
import type { OpenTarget } from "./types.js";

export class OpenFrames {
	constructor(
		private readonly core: BridgeCore,
		private readonly channels: OpenChannels,
		private readonly reads: OpenReads,
	) {}

	message(frame: ServerFrame): void {
		const connector = this.core.options.connector;
		const channels = this.channels;

		if (!canOpen(connector)) return;

		for (const target of channels.targets(frame.channel as string)) {
			if (frame.event === "delete") {
				const subject = frame.subject as MessageRef | undefined;

				if (!subject || !canOpenDelete(connector)) continue;
				if (channels.deleted.has(channels.echoKey(target, subject.did, subject.rkey))) continue;

				channels.task(target, "message.delete", () =>
					connector.openDeleteMessage({ ...channels.ref(target), ...subject }),
				);

				continue;
			}

			const message = frame.message as MessageView | undefined;

			if (!message || this.isEcho(target, message)) continue;

			if (frame.event === "create") {
				channels.task(target, "message.create", async () =>
					connector.openMessage(await this.reads.message(target, message)),
				);
			} else if (frame.event === "update" && canOpenEdit(connector)) {
				channels.task(target, "message.update", async () =>
					connector.openEditMessage(await this.reads.message(target, message)),
				);
			}
		}
	}

	reaction(frame: ServerFrame): void {
		const connector = this.core.options.connector;
		const channels = this.channels;

		if (!canOpenReact(connector)) return;

		const message = frame.target as MessageRef | undefined;
		const bridged = frame.bridged as { registration?: string } | undefined;
		const customEmoji = frame.customEmoji as { uri?: string } | undefined;

		if (!message) return;

		for (const target of channels.targets(frame.channel as string)) {
			if (bridged?.registration === target.registration) continue;

			const reaction = {
				...channels.ref(target),
				did: message.did,
				rkey: message.rkey,
				emoji: frame.emoji as string,
				actor: frame.actor as string,
				...(customEmoji?.uri ? { customEmoji: { uri: customEmoji.uri } } : {}),
			};

			if (frame.event === "delete") {
				channels.task(target, "reaction.delete", () => connector.openRemoveReaction(reaction));
			} else {
				channels.task(target, "reaction.create", () => connector.openAddReaction(reaction));
			}
		}
	}

	label(space: string, subject: MessageRef): void {
		const connector = this.core.options.connector;
		const channels = this.channels;

		if (!canOpenModerate(connector)) return;

		for (const target of channels.targets(space)) {
			if (channels.hidden.has(channels.echoKey(target, subject.did, subject.rkey))) continue;

			channels.task(target, "label.hidden", () =>
				connector.openRemoveMessage({ ...channels.ref(target), ...subject }),
			);
		}
	}

	thread(frame: ServerFrame): void {
		const connector = this.core.options.connector;
		const channels = this.channels;

		if (!canOpen(connector)) return;

		if (frame.event === "delete") {
			if (typeof frame.space !== "string") return;

			const space = frame.space;

			for (const target of this.core.openThreads.get(space) ?? []) {
				channels.untrackThread(target, space);

				if (channels.threadEchoes.has(channels.echoKey(target, "delete", space))) continue;
				if (!canOpenThread(connector)) continue;

				channels.task(target, "thread.delete", () =>
					connector.openDeleteThread({ ...channels.ref(target), thread: space }),
				);
			}

			return;
		}

		if (frame.event !== "create" && frame.event !== "update") return;

		const thread = frame.thread as ThreadView | undefined;

		if (!thread) return;

		for (const open of this.core.openChannels.get(thread.channel) ?? []) {
			const target: OpenTarget = { ...open, channel: thread.channel };
			const tracked = channels.trackThread(target, thread.space);
			const create = frame.event === "create" || tracked;

			const echo = create
				? channels.threadEchoes.has(channels.echoKey(target, "create", thread.space)) ||
					(thread.createdBy === target.community &&
						channels.threadEchoes.take(
							channels.echoKey(target, "pending", thread.channel, thread.name),
						))
				: channels.threadEchoes.has(channels.echoKey(target, "update", thread.space, thread.name));

			if (echo || !canOpenThread(connector)) continue;

			const change = {
				...channels.ref(target),
				thread: thread.space,
				name: thread.name,
				...(thread.anchor ? { anchor: { did: thread.anchor.did, rkey: thread.anchor.rkey } } : {}),
			};

			channels.task(target, `thread.${create ? "create" : "update"}`, () =>
				create ? connector.openCreateThread(change) : connector.openUpdateThread(change),
			);
		}
	}

	private isEcho(target: OpenTarget, message: MessageView): boolean {
		return (
			message.author.did === target.community &&
			message.author.bridge?.registration === target.registration
		);
	}
}
