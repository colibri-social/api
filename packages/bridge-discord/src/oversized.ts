import type { OutboundAttachment } from "@colibri-social/bridge-core";
import { GuildPremiumTier } from "discord.js";
import { colibriToDiscordMarkdown, MAX_DISCORD_CONTENT } from "./markdown.js";

type SplitAttachments = {
	files: OutboundAttachment[];
	oversized: OutboundAttachment[];
};

const MEBIBYTE = 1024 * 1024;
const DEFAULT_UPLOAD_LIMIT = 10 * MEBIBYTE;
const MAX_NOTE_LENGTH = 1500;
const MAX_SHOWN_NAME = 100;
const MARKDOWN_CHARACTERS = /[\\*_~`|[\]()<>@#]/g;

const UPLOAD_LIMITS: Partial<Record<GuildPremiumTier, number>> = {
	[GuildPremiumTier.Tier2]: 50 * MEBIBYTE,
	[GuildPremiumTier.Tier3]: 100 * MEBIBYTE,
};

export const splitAttachments = (
	attachments: OutboundAttachment[],
	tier: GuildPremiumTier,
): SplitAttachments => {
	const limit = UPLOAD_LIMITS[tier] ?? DEFAULT_UPLOAD_LIMIT;

	const isOversized = ({ size }: OutboundAttachment) => {
		return size !== undefined && size > limit;
	};

	return {
		files: attachments.filter((attachment) => !isOversized(attachment)),
		oversized: attachments.filter(isOversized),
	};
};

const shownSize = (size: number | undefined): string => {
	return size === undefined ? "" : ` (${(size / MEBIBYTE).toFixed(1)} MB)`;
};

const noteFor = (attachment: OutboundAttachment, linked: boolean): string => {
	const name = [...(attachment.name ?? "attachment").replace(/\s+/g, " ")]
		.slice(0, MAX_SHOWN_NAME)
		.join("")
		.replace(MARKDOWN_CHARACTERS, "\\$&");

	const label = `${name}${shownSize(attachment.size)} is too large for Discord`;
	const link = linked ? `: [open file](<${attachment.url}>)` : "";

	return attachment.spoiler ? `-# ||${label}${link}||` : `-# ${label}${link}`;
};

export const oversizedNote = (attachments: OutboundAttachment[]): string => {
	const linked = attachments.map((attachment) => noteFor(attachment, true)).join("\n");

	if (linked.length <= MAX_NOTE_LENGTH) return linked;

	return attachments
		.map((attachment) => noteFor(attachment, false))
		.join("\n")
		.slice(0, MAX_NOTE_LENGTH);
};

export const contentWithNote = (markdown: string, note: string): string => {
	if (!note) return colibriToDiscordMarkdown(markdown);

	const content = colibriToDiscordMarkdown(markdown, MAX_DISCORD_CONTENT - note.length - 1);

	return content ? `${content}\n${note}` : note;
};
