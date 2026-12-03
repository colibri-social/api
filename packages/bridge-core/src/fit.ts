import type {
	AttachmentInput,
	CreateThreadInput,
	ImportedMessageInput,
	PostMessageInput,
	RemoteAuthorInput,
	RemoteRoom,
} from "./client.js";
import { byteLength, clampBytes } from "./text.js";

const MAX_NAME_BYTES = 128;
const MAX_FILE_NAME_BYTES = 256;
const MAX_EXTENSION_BYTES = 16;
const TRUNCATION = "...";

export const fitName = (name: string): string => {
	return clampBytes(name, MAX_NAME_BYTES, TRUNCATION);
};

export const fitFileName = (name: string): string => {
	if (byteLength(name) <= MAX_FILE_NAME_BYTES) return name;

	const dot = name.lastIndexOf(".");
	const extension = dot > 0 ? name.slice(dot) : "";
	const kept = byteLength(extension) <= MAX_EXTENSION_BYTES ? extension : "";
	const stem = name.slice(0, name.length - kept.length);

	return `${clampBytes(stem, MAX_FILE_NAME_BYTES - byteLength(kept), TRUNCATION)}${kept}`;
};

export const fitAuthor = (author: RemoteAuthorInput): RemoteAuthorInput => {
	return { ...author, name: fitName(author.name) };
};

const fitAttachment = (attachment: AttachmentInput): AttachmentInput => {
	return attachment.name ? { ...attachment, name: fitFileName(attachment.name) } : attachment;
};

export const fitMessage = <T extends PostMessageInput | ImportedMessageInput>(message: T): T => {
	return {
		...message,
		author: fitAuthor(message.author),
		...(message.attachments ? { attachments: message.attachments.map(fitAttachment) } : {}),
	};
};

export const fitThread = (thread: CreateThreadInput): CreateThreadInput => {
	return { ...thread, name: fitName(thread.name), author: fitAuthor(thread.author) };
};

export const fitRoom = (room: RemoteRoom): RemoteRoom => {
	return {
		...room,
		name: fitName(room.name),
		...(room.parent ? { parent: fitName(room.parent) } : {}),
	};
};
