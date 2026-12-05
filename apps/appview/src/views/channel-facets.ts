import { AtUri, isValidRecordKey } from "@atproto/syntax";
import { COLLECTIONS, LEGACY_COLLECTIONS } from "@colibri-social/lexicons";
import { tryParseSpaceRef } from "@colibri-social/space";

type FacetLike = {
	features: unknown[];
};

const CHANNEL_FEATURE = "social.colibri.beta.richtext.facet#channel";
const ROLE_FEATURE = "social.colibri.beta.richtext.facet#role";
const ROLE_COLLECTIONS: ReadonlySet<string> = new Set([COLLECTIONS.role, LEGACY_COLLECTIONS.role]);

const channelKeyOf = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;
	if (isValidRecordKey(value)) return value;

	return tryParseSpaceRef(value)?.skey;
};

const roleKeyOf = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;
	if (!value.startsWith("at://")) return isValidRecordKey(value) ? value : undefined;

	try {
		const uri = new AtUri(value);

		return ROLE_COLLECTIONS.has(uri.collection) && isValidRecordKey(uri.rkey)
			? uri.rkey
			: undefined;
	} catch {
		return undefined;
	}
};

const repairFeature = (feature: unknown): unknown => {
	const typed = feature as { $type?: string; channel?: unknown; role?: unknown };

	if (typed?.$type === CHANNEL_FEATURE) {
		const key = channelKeyOf(typed.channel);

		return key ? { ...typed, channel: key } : undefined;
	}

	if (typed?.$type === ROLE_FEATURE) {
		const key = roleKeyOf(typed.role);

		return key ? { ...typed, role: key } : undefined;
	}

	return feature;
};

export const repairFacets = <T extends FacetLike>(
	facets: T[] | null | undefined,
): T[] | undefined => {
	if (!facets) return undefined;

	const repaired = facets.flatMap((facet) => {
		const features = facet.features.map(repairFeature).filter((feature) => feature !== undefined);

		return features.length ? [{ ...facet, features }] : [];
	});

	return repaired.length ? repaired : undefined;
};
