const TID_PATTERN = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;
const TID_ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";
const CLOCK_ID_BITS = 10n;

export const tidMillis = (value: string): number | null => {
	if (!TID_PATTERN.test(value)) return null;

	let decoded = 0n;

	for (const letter of value) decoded = decoded * 32n + BigInt(TID_ALPHABET.indexOf(letter));

	return Number((decoded >> CLOCK_ID_BITS) / 1000n);
};
