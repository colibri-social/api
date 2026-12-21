import { describe, expect, it, vi } from "vitest";
import { cachedPerSpace, type MovedCache } from "./moved-cache.js";

const COMMUNITY = "did:plc:7fkdlwjqmzcuvvpjbztkcccc";
const FIRST = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3lkfirst000000`;
const SECOND = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3lksecond00000`;

const memoryCache = (): MovedCache & { communities: string[] } => {
	const entries = new Map<string, Promise<unknown>>();
	const communities: string[] = [];

	return {
		communities,
		get<T>(community: string, key: string, load: () => Promise<T>): Promise<T> {
			communities.push(community);

			const hit = entries.get(key);

			if (hit) return hit as Promise<T>;

			const value = load();

			entries.set(key, value);

			return value;
		},
	};
};

const lookup = (cache: MovedCache | undefined, spaces: string[], sources: string[]) => {
	const load = vi.fn(async (missing: readonly string[]) => {
		return new Map(missing.map((space) => [space, [space]]));
	});

	const result = cachedPerSpace({
		cache,
		kind: "in",
		spaces,
		sources,
		load,
		empty: (): string[] => [],
	});

	return { load, result };
};

describe("cachedPerSpace", () => {
	it("loads every missing space in one batch", async () => {
		const { load, result } = lookup(memoryCache(), [FIRST, SECOND], [COMMUNITY]);

		expect(await result).toEqual(
			new Map([
				[FIRST, [FIRST]],
				[SECOND, [SECOND]],
			]),
		);

		expect(load).toHaveBeenCalledTimes(1);
	});

	it("loads only the spaces the cache does not hold", async () => {
		const cache = memoryCache();

		await lookup(cache, [FIRST], [COMMUNITY]).result;

		const { load, result } = lookup(cache, [FIRST, SECOND], [COMMUNITY]);

		await result;

		expect(load).toHaveBeenCalledWith([SECOND]);
		expect(cache.communities.every((community) => community === COMMUNITY)).toBe(true);
	});

	it("keeps entries for different label sources apart", async () => {
		const cache = memoryCache();

		await lookup(cache, [FIRST], [COMMUNITY]).result;

		const { load, result } = lookup(cache, [FIRST], [COMMUNITY, "did:plc:labeler"]);

		await result;

		expect(load).toHaveBeenCalledTimes(1);
	});

	it("loads directly without a cache", async () => {
		const { load, result } = lookup(undefined, [FIRST, FIRST], [COMMUNITY]);

		expect(await result).toEqual(new Map([[FIRST, [FIRST]]]));
		expect(load).toHaveBeenCalledWith([FIRST]);
	});
});
