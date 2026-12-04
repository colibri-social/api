export type ColibriChannelLink = {
	space: string;
	channel: string;
};

const APP_HOSTS = new Set(["colibri.social", "spaces.colibri.social"]);
const CHANNEL_TYPE_PREFIX = "social.colibri.beta.channel.";

const decodeSegments = (segments: string[]): string[] | null => {
	try {
		return segments.map((segment) => decodeURIComponent(segment));
	} catch {
		return null;
	}
};

const parseUrl = (uri: string): URL | null => {
	try {
		return new URL(uri);
	} catch {
		return null;
	}
};

export const colibriChannelLink = (uri: string): ColibriChannelLink | null => {
	const url = parseUrl(uri);

	if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return null;
	if (!APP_HOSTS.has(url.hostname)) return null;

	const segments = decodeSegments(url.pathname.split("/").filter(Boolean));

	if (!segments || segments.length !== 5) return null;

	const [app, section, space, channelType, channel] = segments;

	if (app !== "app" || section !== "c" || !space || !channel) return null;
	if (!space.startsWith("did:")) return null;
	if (!channelType?.startsWith(CHANNEL_TYPE_PREFIX)) return null;

	return { space, channel };
};
