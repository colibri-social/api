import type { Database } from "@colibri-social/appview-db";
import { sql } from "drizzle-orm";

export const forEachValue = ({ dialect }: Database, values: readonly string[]) => {
	const unique = [...new Set(values)];

	if (dialect === "postgres") return sql`unnest(${sql.param(unique)}::text[]) as wanted(value)`;

	return sql`(select value from json_each(${JSON.stringify(unique)})) as wanted`;
};
