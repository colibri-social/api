import { openDatabase } from "@colibri-social/appview-db";
import { createLogger } from "../src/logger.js";
import { repairReplyPlacements } from "../src/repair-reply-placements.js";

const log = createLogger({
	LOG_LEVEL: "info",
	NODE_ENV: process.env.NODE_ENV === "production" ? "production" : "development",
});

const url = process.env.DATABASE_URL;

if (!url) {
	log.error("repair.missingDatabaseUrl");
	process.exit(1);
}

const authToken = process.env.DATABASE_AUTH_TOKEN;
const database = openDatabase({ url, ...(authToken ? { authToken } : {}), maxConnections: 2 });

try {
	const apply = process.argv.includes("--apply");
	const repaired = await repairReplyPlacements(database, { apply, log });

	log.info({ repaired, apply }, "repair.done");
} catch (error) {
	log.error({ err: error }, "repair.failed");
	process.exitCode = 1;
} finally {
	await database.close();
}
