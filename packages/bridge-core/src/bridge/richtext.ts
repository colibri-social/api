import type { MessageView } from "../client.js";
import { colibriChannelLink } from "../links.js";
import {
	type Feature,
	parseTimeReferenceId,
	type RemoteReference,
	TIME_STYLES,
	timeReferenceId,
} from "../text.js";
import type { Portal } from "./types.js";

const INVALID_HANDLE = "handle.invalid";
const MAX_THREAD_NAME = 128;
const FALLBACK_THREAD_NAME = "Thread";
const CHANNEL_FEATURE = "social.colibri.beta.richtext.facet#channel";
const BRIDGED_MENTION_FEATURE = "social.colibri.beta.richtext.facet#bridgedMention";
const TIME_FEATURE = "social.colibri.beta.richtext.facet#time";

const timeFeature = (id: string): Feature | null => {
	const reference = parseTimeReferenceId(id);
	const date = reference ? new Date(reference.seconds * 1000) : null;

	if (!reference || !date || Number.isNaN(date.getTime())) return null;

	return {
		$type: TIME_FEATURE,
		datetime: date.toISOString(),
		style: reference.style,
	} as Feature;
};

const timeReference = (feature: Record<string, unknown>): RemoteReference | null => {
	const milliseconds = Date.parse(String(feature.datetime));
	const style = TIME_STYLES.find((known) => known === feature.style) ?? "relative";

	if (Number.isNaN(milliseconds)) return null;

	return {
		kind: "time",
		id: timeReferenceId({ seconds: Math.floor(milliseconds / 1000), style }),
	};
};

const skeyOf = (space: string): string => {
	return space.split("/").at(-1) ?? space;
};

export const threadName = (name: string): string => {
	return [...name.trim()].slice(0, MAX_THREAD_NAME).join("") || FALLBACK_THREAD_NAME;
};

export const quoted = (markdown: string): string => {
	return markdown
		.split("\n")
		.map((line) => `> ${line}`)
		.join("\n");
};

export const colibriAuthor = (profile: MessageView["author"]) => {
	return {
		did: profile.did,
		name: profile.displayName,
		...(profile.handle && profile.handle !== INVALID_HANDLE ? { handle: profile.handle } : {}),
		...(profile.avatar ? { avatarUrl: profile.avatar } : {}),
	};
};

export const resolver = (portal: Portal): ((reference: RemoteReference) => Feature | null) => {
	return (reference) => {
		if (reference.kind === "time") return timeFeature(reference.id);

		if (reference.kind === "room") {
			const link = portal.links.find((held) => held.remoteRoom === reference.id);

			return link ? ({ $type: CHANNEL_FEATURE, channel: skeyOf(link.channel) } as Feature) : null;
		}

		return {
			$type: BRIDGED_MENTION_FEATURE,
			registration: portal.registration,
			platform: portal.platform,
			remoteId: reference.id,
		} as Feature;
	};
};

export const linkResolver = (community: string): ((uri: string) => Feature | null) => {
	return (uri) => {
		const link = colibriChannelLink(uri);

		if (link?.space !== community) return null;

		return { $type: CHANNEL_FEATURE, channel: link.channel } as Feature;
	};
};

export const referrer = (portal: Portal): ((feature: Feature) => RemoteReference | null) => {
	return (feature) => {
		const value = feature as Feature & Record<string, unknown>;

		if (value.$type === TIME_FEATURE) return timeReference(value);

		if (value.$type === CHANNEL_FEATURE) {
			const link = portal.links.find((held) => skeyOf(held.channel) === value.channel);

			return link ? { kind: "room", id: link.remoteRoom } : null;
		}

		if (value.$type === BRIDGED_MENTION_FEATURE && value.registration === portal.registration) {
			return { kind: "user", id: String(value.remoteId) };
		}

		return null;
	};
};
