import { type Column, is, type SQL, sql } from "drizzle-orm";
import { PgColumn } from "drizzle-orm/pg-core";

export const anyOf = (column: Column, values: readonly string[]): SQL => {
	if (is(column, PgColumn)) return sql`${column} = any(${sql.param(values)})`;

	return sql`${column} in (select value from json_each(${JSON.stringify(values)}))`;
};
