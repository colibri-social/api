import type { Facet } from "./client.js";
import { facetsToSource, normalizeWhitespace, parseMarkdown } from "./markdown.js";

export const MAX_TEXT_LENGTH = 2048;

const encoder = new TextEncoder();

export type ColibriText = {
	text: string;
	facets: Facet[];
};

export type Feature = Facet["features"][number];

export type RemoteReference = { kind: "user" | "room" | "time"; id: string };

export const TIME_STYLES = [
	"time-short",
	"time-long",
	"date-short",
	"date-long",
	"datetime-short",
	"datetime-long",
	"relative",
] as const;

export type TimeStyle = (typeof TIME_STYLES)[number];

export type TimeReference = { seconds: number; style: TimeStyle };

const isTimeStyle = (value: string): value is TimeStyle => {
	return (TIME_STYLES as readonly string[]).includes(value);
};

export const timeReferenceId = (reference: TimeReference): string => {
	return `${reference.seconds}:${reference.style}`;
};

export const parseTimeReferenceId = (id: string): TimeReference | null => {
	const match = /^(-?\d+):([a-z-]+)$/.exec(id);
	const seconds = Number(match?.[1]);

	if (!match?.[2] || !isTimeStyle(match[2]) || !Number.isSafeInteger(seconds)) return null;

	return { seconds, style: match[2] };
};

const REFERENCE_PREFIX = "bridge:";

export const referenceUri = (reference: RemoteReference): string => {
	return `${REFERENCE_PREFIX}${reference.kind}/${reference.id}`;
};

export const parseReferenceUri = (uri: string): RemoteReference | null => {
	const match = /^bridge:(user|room|time)\/(.+)$/.exec(uri);

	return match?.[1] && match[2]
		? { kind: match[1] as RemoteReference["kind"], id: match[2] }
		: null;
};

export const referenceMarkdown = (label: string, reference: RemoteReference): string => {
	return `[${label.replace(/[[\]]/g, "")}](${referenceUri(reference)})`;
};

const isLink = (feature: Feature): feature is Feature & { uri: string } => {
	return feature.$type === "social.colibri.beta.richtext.facet#link" && "uri" in feature;
};

const resolveReferences = (
	facets: Facet[],
	resolve: (reference: RemoteReference) => Feature | null,
	resolveLink: (uri: string) => Feature | null,
): Facet[] => {
	return facets.flatMap((facet) => {
		const features = facet.features.flatMap((feature) => {
			if (!isLink(feature)) return [feature];
			if (!feature.uri.startsWith(REFERENCE_PREFIX)) return [resolveLink(feature.uri) ?? feature];

			const reference = parseReferenceUri(feature.uri);
			const resolved = reference ? resolve(reference) : null;

			return resolved ? [resolved] : [];
		});

		return features.length > 0 ? [{ ...facet, features }] : [];
	});
};

export const markdownToColibri = (
	markdown: string,
	resolve: (reference: RemoteReference) => Feature | null = () => null,
	resolveLink: (uri: string) => Feature | null = () => null,
): ColibriText => {
	const parsed = normalizeWhitespace(parseMarkdown(markdown));

	return clampText({
		text: parsed.text,
		facets: resolveReferences(parsed.facets as Facet[], resolve, resolveLink),
	});
};

export const colibriToMarkdown = (
	text: string,
	facets: readonly Facet[] = [],
	refer: (feature: Feature) => RemoteReference | null = () => null,
): string => {
	const { source, atoms } = facetsToSource(text, [...facets]);
	let out = source;

	for (const atom of [...atoms].sort((a, b) => b.start - a.start)) {
		const reference = refer(atom.feature as Feature);

		if (!reference) continue;

		out = `${out.slice(0, atom.start)}${referenceMarkdown(out.slice(atom.start, atom.end), reference)}${out.slice(atom.end)}`;
	}

	return out;
};

const TRUNCATION = "...";

export const byteLength = (value: string): number => {
	return encoder.encode(value).length;
};

export const clampBytes = (value: string, maxBytes: number, suffix = ""): string => {
	if (byteLength(value) <= maxBytes) return value;

	const budget = maxBytes - byteLength(suffix);

	let kept = "";
	let size = 0;

	for (const char of value) {
		const charSize = byteLength(char);

		if (size + charSize > budget) break;

		kept += char;
		size += charSize;
	}

	return `${kept}${suffix}`;
};

export const clampText = (input: ColibriText, maxLength = MAX_TEXT_LENGTH): ColibriText => {
	if (encoder.encode(input.text).length <= maxLength) return input;

	const budget = maxLength - encoder.encode(TRUNCATION).length;

	let kept = "";
	let limit = 0;

	for (const char of input.text) {
		const size = encoder.encode(char).length;

		if (limit + size > budget) break;

		kept += char;
		limit += size;
	}

	return {
		text: `${kept}${TRUNCATION}`,
		facets: input.facets.filter((facet) => facet.index.byteEnd <= limit),
	};
};
