import {
	type AtprotoData,
	type DidDocument,
	getDidKeyFromMultibase,
	parseToAtprotoDocument,
} from "@atproto/identity";

const keyIn = (document: DidDocument, did: string, fragment: string): string | undefined => {
	const method = document.verificationMethod?.find(
		(entry) => entry.id === `#${fragment}` || entry.id === `${did}#${fragment}`,
	);

	if (!method?.publicKeyMultibase) return undefined;

	return getDidKeyFromMultibase({
		type: method.type,
		publicKeyMultibase: method.publicKeyMultibase,
	});
};

export class ParsedDocuments {
	private readonly parsed = new WeakMap<DidDocument, Partial<AtprotoData>>();
	private readonly keys = new WeakMap<DidDocument, Map<string, string | undefined>>();

	atproto(document: DidDocument): Partial<AtprotoData> {
		const known = this.parsed.get(document);

		if (known) return known;

		const parsed = parseToAtprotoDocument(document);

		this.parsed.set(document, parsed);

		return parsed;
	}

	key(document: DidDocument, did: string, fragment: string): string | undefined {
		const known = this.keys.get(document) ?? new Map<string, string | undefined>();

		if (known.has(fragment)) return known.get(fragment);

		const key = keyIn(document, did, fragment);

		known.set(fragment, key);
		this.keys.set(document, known);

		return key;
	}
}
