const POSTGRES_UNIQUE_VIOLATION = "23505";

const isUniqueCode = (error: unknown): boolean => {
	if (!(error instanceof Error)) return false;

	const { code } = error as { code?: unknown };

	if (code === POSTGRES_UNIQUE_VIOLATION) return true;

	return (
		typeof code === "string" &&
		code.startsWith("SQLITE_CONSTRAINT") &&
		error.message.includes("UNIQUE constraint failed")
	);
};

export const isUniqueViolation = (error: unknown): boolean => {
	return isUniqueCode(error) || (error instanceof Error && isUniqueCode(error.cause));
};
