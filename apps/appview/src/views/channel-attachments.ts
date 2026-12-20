import { isResizableImage, type Variant } from "@colibri-social/blobs";
import { asUri, blobCid, type social } from "@colibri-social/lexicons";
import type { ActorViews } from "./actor.js";
import type { AttachmentView, MessageView } from "./channel.js";
import type { MessageRow } from "./channel-moves.js";
import type { ChannelDeps } from "./channel-policy.js";

type ForwardView = social.colibri.beta.channel.defs.ForwardView;

export type RawAttachment = {
	blob?: { ref?: unknown; mimeType?: string; size?: number };
	name?: string;
	width?: number;
	height?: number;
	spoiler?: boolean;
	alt?: string;
};

export type RawForward = {
	source?: { space?: string; did?: string; rkey?: string; cid?: string };
	createdAt?: string;
	text?: string;
	facets?: unknown[];
	attachments?: RawAttachment[];
};

const isDimension = (value: unknown): value is number => {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
};

export const hasBlob = (item: RawAttachment): boolean => {
	return Boolean(blobCid(item.blob) && item.blob?.mimeType);
};

export const isForward = (raw: RawForward | null): boolean => {
	return Boolean(raw?.source?.space && raw.source.did && raw.source.rkey);
};

export const attachmentKindOf = (mimeType: string) => {
	if (mimeType === "image/gif") return "gif";
	if (mimeType.startsWith("image/")) return "image";
	if (mimeType.startsWith("video/")) return "video";

	return "file";
};

const repoBlobUrl = ({ ctx }: ChannelDeps, did: string, cid: string, variant?: Variant): string => {
	const url = new URL("/xrpc/social.colibri.beta.blob.get", ctx.config.PUBLIC_URL);

	url.searchParams.set("did", did);
	url.searchParams.set("cid", cid);

	if (variant) url.searchParams.set("variant", variant);

	return url.toString();
};

export const attachmentViews = (
	deps: ChannelDeps,
	space: string,
	author: string,
	raw: RawAttachment[] | null,
	viewer: string | null,
	fromRepo = false,
): AttachmentView[] => {
	const out: AttachmentView[] = [];

	for (const item of raw ?? []) {
		const cid = blobCid(item.blob);
		const mimeType = item.blob?.mimeType;

		if (!cid || !mimeType) continue;

		const link = (variant?: Variant) => {
			return asUri(
				fromRepo
					? repoBlobUrl(deps, author, cid, variant)
					: deps.actors.spaceBlobUrl(author, cid, space, viewer, variant),
			);
		};

		out.push({
			url: link(),
			...(isResizableImage(mimeType) ? { previewUrl: link("timeline") } : {}),
			name: item.name,
			mimeType,
			size: item.blob?.size,
			...(isDimension(item.width) && isDimension(item.height)
				? { width: item.width, height: item.height }
				: {}),
			...(item.spoiler === true ? { spoiler: true } : {}),
			...(typeof item.alt === "string" && item.alt ? { alt: item.alt } : {}),
		} as AttachmentView);
	}

	return out;
};

export const rowAttachments = (
	deps: ChannelDeps,
	space: string,
	row: MessageRow,
	viewer: string | null,
): AttachmentView[] => {
	return attachmentViews(
		deps,
		space,
		row.author,
		row.attachments as RawAttachment[] | null,
		viewer,
		row.fromLegacyRepo,
	);
};

export const signedForViewer = (
	actors: ActorViews,
	message: MessageView,
	viewer: string,
): MessageView => {
	const isMessage = message.parent?.$type === "social.colibri.beta.channel.defs#messageView";

	const parent = isMessage
		? signedForViewer(actors, message.parent as MessageView, viewer)
		: message.parent;

	const sign = (url: string) => {
		return asUri(actors.signForViewer(url, viewer));
	};

	const signAll = (attachments: readonly AttachmentView[]): AttachmentView[] => {
		return attachments.map(
			(attachment) =>
				({
					...attachment,
					url: sign(attachment.url),
					...(attachment.previewUrl ? { previewUrl: sign(attachment.previewUrl) } : {}),
				}) as AttachmentView,
		);
	};

	const author =
		message.author.bridge && message.author.avatar
			? { ...message.author, avatar: sign(message.author.avatar) }
			: message.author;

	const forwardAttachments = message.forward?.attachments ?? [];

	const forward = message.forward
		? ({ ...message.forward, attachments: signAll(forwardAttachments) } as ForwardView)
		: undefined;

	if (
		message.attachments.length === 0 &&
		forwardAttachments.length === 0 &&
		parent === message.parent &&
		author === message.author
	) {
		return message;
	}

	return {
		...message,
		author,
		parent,
		forward: forward ?? message.forward,
		attachments: signAll(message.attachments),
	} as MessageView;
};
