import type { AttachmentInput, ForwardInput } from "../client.js";
import type { InboundEvent } from "../connector.js";
import { markdownToColibri } from "../text.js";
import { attachmentsFor } from "./attachments.js";
import type { AvatarSync } from "./avatars.js";
import type { BridgeCore } from "./core.js";
import { colibriRecordKey, parseColibriRecordKey } from "./keys.js";
import { linkResolver, quoted, resolver } from "./richtext.js";
import type { InboundMessage, Portal, PreparedMessage } from "./types.js";

type InboundForward = NonNullable<Extract<InboundEvent, { type: "message" }>["forward"]>;

type PreparedForward = {
	forward?: ForwardInput;
	quote?: string;
	attachments: AttachmentInput[];
};

export class MessagePreparer {
	constructor(
		private readonly core: BridgeCore,
		private readonly avatars: AvatarSync,
	) {}

	async prepare(portal: Portal, message: InboundMessage): Promise<PreparedMessage | null> {
		const core = this.core;
		const registration = core.mappingRegistration(portal);
		const forwarded = message.forward ? await this.forwardFor(portal, message.forward) : null;

		const markdown = [message.markdown, forwarded?.quote]
			.filter((part): part is string => Boolean(part?.trim()))
			.join("\n\n");

		const { text, facets } = markdownToColibri(
			markdown,
			resolver(portal),
			linkResolver(portal.community),
		);

		const attachments = [
			...(await attachmentsFor(core, portal, message.attachments)).attachments,
			...(forwarded?.attachments ?? []),
		];

		const forward = forwarded?.forward;

		if (text.trim().length === 0 && attachments.length === 0 && !forward) return null;

		const parentMapping = message.replyTo
			? await core.store.byRemote({
					registration,
					kind: "message",
					remoteId: message.replyTo,
				})
			: null;

		const parent = parentMapping ? parseColibriRecordKey(parentMapping.rkey) : null;
		const avatar = await this.avatars.avatarFor(portal, message.author);

		return {
			author: {
				id: message.author.id,
				name: message.author.name,
				...(avatar ? { avatar } : {}),
			},
			text,
			...(facets.length > 0 ? { facets } : {}),
			...(parent ? { parent: { did: parent.did, rkey: parent.rkey } } : {}),
			...(attachments.length > 0 ? { attachments } : {}),
			...(forward ? { forward } : {}),
		};
	}

	async mapMessage(portal: Portal, remoteId: string, rkey: string): Promise<void> {
		await this.core.store.put({
			registration: this.core.mappingRegistration(portal),
			channel: portal.channel,
			kind: "message",
			remoteId,
			rkey: colibriRecordKey({ channel: portal.channel, did: portal.community, rkey }),
			origin: "remote",
		});
	}

	private async forwardFor(portal: Portal, forward: InboundForward): Promise<PreparedForward> {
		const core = this.core;
		const { attachments } = await attachmentsFor(core, portal, forward.attachments);

		const source = forward.remoteMessage
			? await core.store.byRemote({
					registration: core.mappingRegistration(portal),
					kind: "message",
					remoteId: forward.remoteMessage,
				})
			: null;

		const key = source ? parseColibriRecordKey(source.rkey) : null;

		if (!key) {
			return {
				...(forward.markdown.trim() ? { quote: quoted(forward.markdown) } : {}),
				attachments,
			};
		}

		const { text, facets } = markdownToColibri(
			forward.markdown,
			resolver(portal),
			linkResolver(portal.community),
		);

		return {
			forward: {
				source: { space: key.channel, did: key.did, rkey: key.rkey },
				createdAt: forward.createdAt ?? new Date().toISOString(),
				text,
				...(facets.length > 0 ? { facets } : {}),
				...(attachments.length > 0 ? { attachments } : {}),
			},
			attachments: [],
		};
	}
}
