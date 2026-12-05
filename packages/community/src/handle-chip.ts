export type HandleChipPolicy = "owner" | "host" | "none";

export const handleChipPolicy = (value: unknown): HandleChipPolicy => {
	return value === "host" || value === "none" ? value : "owner";
};
