export const envFlag = (value: string | undefined, fallback: boolean): boolean => {
	return value === undefined || value === "" ? fallback : value !== "false";
};
