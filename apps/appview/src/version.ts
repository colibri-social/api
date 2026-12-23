import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const readPackageVersion = (): string => {
	try {
		const path = fileURLToPath(new URL("../package.json", import.meta.url));
		const parsed = JSON.parse(readFileSync(path, "utf8")) as { version?: string };

		return parsed.version ?? "0.0.0";
	} catch {
		return "0.0.0";
	}
};

export const resolveVersion = (): string => {
	return process.env.VERSION || readPackageVersion();
};
