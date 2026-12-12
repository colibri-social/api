import type { ForwardInput, RegistrationRef } from "../client.js";
import type { OpenChannelForwardInput, OpenEmitResult, OpenInboundEvent } from "../connector.js";
import { markdownToColibri } from "../text.js";
import { attachmentsFor } from "./attachments.js";
import type { AvatarSync } from "./avatars.js";
import type { BridgeCore } from "./core.js";
import type { OpenChannels } from "./open-channels.js";
import { linkResolver, quoted, threadName } from "./richtext.js";
import type { AttachmentResult, OpenTarget } from "./types.js";

type OpenMessageEvent = Extract<OpenInboundEvent, { type: "message" }>;

type OpenForwarded = AttachmentResult & { forward?: ForwardInput; quote?: string };

export class OpenEmitter {
	constructor(
		private readonly core: BridgeCore,
		private readonly channels: OpenChannels,
		private readonly avatars: AvatarSync,
	) {}

	async emit(event: OpenInboundEvent): Promise<OpenEmitResult> {
		const core = this.core;
		const channels = this.channels;
		const target = await channels.resolve(event);
		const ref = { community: target.community, registration: target.registration };
		const space = target.thread ?? target.channel;
		const client = core.options.client;

		const call = <T>(work: () => Promise<T>) => {
			return core.retrying(work, core.emitRetries);
		};

		switch (event.type) {
			case "message":
				return this.post(target, event);
			case "messageEdit": {
				const { text, facets } = markdownToColibri(
					event.markdown,
					undefined,
					linkResolver(target.community),
				);

				await call(() =>
					client.editMessage({
						...ref,
						channel: space,
						rkey: event.rkey,
						text,
						...(facets.length > 0 ? { facets } : {}),
					}),
				);

				return { rkey: event.rkey, dropped: [] };
			}
			case "messageDelete":
				channels.deleted.add(channels.echoKey(target, target.community, event.rkey));
				await call(() => client.deleteMessage({ ...ref, channel: space, rkey: event.rkey }));

				return { rkey: event.rkey, dropped: [] };
			case "messageRemove":
				if (!target.mirrorModeration) {
					throw new Error(
						`Registration ${target.registration} may not remove messages because mirrorModeration is off`,
					);
				}

				channels.hidden.add(channels.echoKey(target, event.did, event.rkey));

				await call(() =>
					client.hideMessage({
						...ref,
						channel: space,
						subject: { did: event.did, rkey: event.rkey },
						...(event.reason ? { reason: event.reason } : {}),
					}),
				);

				return { dropped: [] };
			case "reactionAdd": {
				const { rkey } = await call(() =>
					client.addReaction({
						...ref,
						channel: space,
						author: { id: event.author.id, name: event.author.name },
						target: { did: event.did, rkey: event.rkey },
						emoji: event.emoji,
					}),
				);

				return { rkey, dropped: [] };
			}
			case "reactionRemove":
				await call(() => client.removeReaction({ ...ref, channel: space, rkey: event.rkey }));

				return { rkey: event.rkey, dropped: [] };
			case "threadCreate": {
				const name = threadName(event.name);
				const avatar = await this.avatars.avatarFor(ref, event.author);

				channels.threadEchoes.add(channels.echoKey(target, "pending", target.channel, name));

				const { thread } = await call(() =>
					client.createThread({
						...ref,
						channel: target.channel,
						name,
						author: { id: event.author.id, name: event.author.name, ...(avatar ? { avatar } : {}) },
						...(event.anchor ? { anchor: event.anchor } : {}),
					}),
				);

				channels.threadEchoes.add(channels.echoKey(target, "create", thread));
				channels.trackThread({ ...target, thread }, thread);

				return { thread, dropped: [] };
			}
			case "threadUpdate": {
				const name = threadName(event.name);

				channels.threadEchoes.add(channels.echoKey(target, "update", event.thread, name));
				await call(() => client.updateThread({ ...ref, thread: event.thread, name }));

				return { thread: event.thread, dropped: [] };
			}
			case "threadDelete":
				channels.threadEchoes.add(channels.echoKey(target, "delete", event.thread));
				await call(() => client.deleteThread({ ...ref, thread: event.thread }));
				channels.untrackThread(target, event.thread);

				return { thread: event.thread, dropped: [] };
			default:
				throw new Error(`Unknown open channel event ${(event as { type: string }).type}`);
		}
	}

	private async post(target: OpenTarget, event: OpenMessageEvent): Promise<OpenEmitResult> {
		const core = this.core;
		const ref = { community: target.community, registration: target.registration };
		const forwarded = event.forward ? await this.forward(ref, event.forward) : null;

		const markdown = [event.markdown, forwarded?.quote]
			.filter((part): part is string => Boolean(part?.trim()))
			.join("\n\n");

		const { text, facets } = markdownToColibri(markdown, undefined, linkResolver(target.community));
		const own = await attachmentsFor(core, ref, event.attachments);
		const attachments = [...own.attachments, ...(forwarded?.attachments ?? [])];
		const dropped = [...own.dropped, ...(forwarded?.dropped ?? [])];
		const forward = forwarded?.forward;

		if (text.trim().length === 0 && attachments.length === 0 && !forward) return { dropped };

		const avatar = await this.avatars.avatarFor(ref, event.author);

		const { rkey, avatarDropped } = await core.retrying(
			() =>
				core.options.client.postMessage({
					...ref,
					channel: target.thread ?? target.channel,
					author: {
						id: event.author.id,
						name: event.author.name,
						...(avatar ? { avatar } : {}),
					},
					text,
					...(facets.length > 0 ? { facets } : {}),
					...(event.replyTo
						? { parent: { did: event.replyTo.did, rkey: event.replyTo.rkey } }
						: {}),
					...(attachments.length > 0 ? { attachments } : {}),
					...(forward ? { forward } : {}),
				}),
			core.emitRetries,
		);

		if (avatarDropped) await this.avatars.forgetAvatar(ref, event.author.id);

		return { rkey, dropped };
	}

	private async forward(
		ref: RegistrationRef,
		forward: OpenChannelForwardInput,
	): Promise<OpenForwarded> {
		const uploaded = await attachmentsFor(this.core, ref, forward.attachments);

		if (!forward.source) {
			return {
				...(forward.markdown.trim() ? { quote: quoted(forward.markdown) } : {}),
				...uploaded,
			};
		}

		const { text, facets } = markdownToColibri(
			forward.markdown,
			undefined,
			linkResolver(ref.community),
		);

		return {
			forward: {
				source: {
					space: forward.source.channel,
					did: forward.source.did,
					rkey: forward.source.rkey,
				},
				createdAt: forward.createdAt ?? new Date().toISOString(),
				text,
				...(facets.length > 0 ? { facets } : {}),
				...(uploaded.attachments.length > 0 ? { attachments: uploaded.attachments } : {}),
			},
			attachments: [],
			dropped: uploaded.dropped,
		};
	}
}
