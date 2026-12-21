import { tryParseSpaceRef } from "@colibri-social/space";

export type MovedCache = {
	get<T>(community: string, key: string, load: () => Promise<T>): Promise<T>;
};

type PerSpaceLookup<T> = {
	cache: MovedCache | undefined;
	kind: string;
	spaces: readonly string[];
	sources: readonly string[];
	load: (spaces: readonly string[]) => Promise<Map<string, T>>;
	empty: () => T;
};

export const cachedPerSpace = async <T>(lookup: PerSpaceLookup<T>): Promise<Map<string, T>> => {
	const { cache, kind, sources, load, empty } = lookup;
	const spaces = [...new Set(lookup.spaces)];

	if (!cache) {
		const loaded = await load(spaces);

		return new Map(spaces.map((space) => [space, loaded.get(space) ?? empty()]));
	}

	const sourcesKey = [...new Set(sources)].sort().join(",");
	const missing: string[] = [];
	let batch: Promise<Map<string, T>> | undefined;

	const loadMissing = (space: string): Promise<T> => {
		missing.push(space);
		batch ??= Promise.resolve().then(() => load(missing));

		return batch.then((loaded) => loaded.get(space) ?? empty());
	};

	const values = await Promise.all(
		spaces.map((space) => {
			const community = tryParseSpaceRef(space)?.authority;

			if (!community) return loadMissing(space);

			return cache.get(community, `${kind} ${space} ${sourcesKey}`, () => loadMissing(space));
		}),
	);

	return new Map(spaces.map((space, index) => [space, values[index] as T]));
};
