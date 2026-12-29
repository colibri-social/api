import { type AttachmentInput, isUnreachable, type RegistrationRef } from "../client.js";
import type { DroppedAttachment, RemoteAttachment } from "../connector.js";
import type { BridgeCore } from "./core.js";
import type { AttachmentResult } from "./types.js";

const DEFAULT_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export const attachmentsFor = async (
	core: BridgeCore,
	owner: RegistrationRef,
	attachments: ReadonlyArray<RemoteAttachment> = [],
): Promise<AttachmentResult> => {
	const out: AttachmentInput[] = [];
	const dropped: DroppedAttachment[] = [];
	const limit = core.options.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;

	const drop = (attachment: RemoteAttachment, reason: DroppedAttachment["reason"]) => {
		dropped.push({ ...attachment, reason });
		core.metrics.count("attachmentsDropped", { reason });

		core.log.warn(
			{ registration: owner.registration, url: attachment.url, reason },
			"bridge.attachment.dropped",
		);
	};

	for (const attachment of attachments) {
		if (attachment.size !== undefined && attachment.size > limit) {
			drop(attachment, "tooLarge");

			continue;
		}

		let fetched: { bytes: Uint8Array; mimeType: string };

		try {
			fetched = await core.options.client.fetchBytes(attachment.url);
		} catch {
			drop(attachment, "fetchFailed");

			continue;
		}

		if (fetched.bytes.byteLength > limit) {
			drop(attachment, "tooLarge");

			continue;
		}

		try {
			const { bytes, mimeType } = fetched;

			const blob = await core.retrying(() => {
				return core.options.client.uploadBlob(core.ref(owner), bytes, mimeType);
			});

			out.push({
				blob,
				...(attachment.name ? { name: attachment.name } : {}),
				...(attachment.alt ? { alt: attachment.alt } : {}),
				...(attachment.spoiler ? { spoiler: true } : {}),
			});
		} catch (error) {
			if (isUnreachable(error)) throw error;

			drop(attachment, "uploadFailed");
		}
	}

	return { attachments: out, dropped };
};
