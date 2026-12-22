const KEY_SEPARATOR = " ";

export const encodeKey = (space: string, author: string) => {
	return `${space}${KEY_SEPARATOR}${author}`;
};

export const decodeKey = (key: string) => {
	const [space = "", author = ""] = key.split(KEY_SEPARATOR);

	return { space, author };
};

const mixBits = (hash: number): number => {
	const first = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
	const second = Math.imul(first ^ (first >>> 13), 0xc2b2ae35);

	return (second ^ (second >>> 16)) >>> 0;
};

export const spreadFraction = (key: string): number => {
	let hash = 0;

	for (let index = 0; index < key.length; index++) {
		hash = (hash * 31 + key.charCodeAt(index)) >>> 0;
	}

	return mixBits(hash) / 0x1_0000_0000;
};

export const laterRev = (a: string | null, b: string | null): string | null => {
	if (!a) return b;
	if (!b) return a;

	return a > b ? a : b;
};
