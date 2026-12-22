import type { Queryable } from "@colibri-social/appview-db";

export const BATCH_ROWS = 1_000;

export const inBatches = async <Row, Result>(
	db: Queryable,
	rows: readonly Row[],
	write: (db: Queryable, batch: Row[]) => Promise<Result[]>,
): Promise<Result[]> => {
	if (rows.length <= BATCH_ROWS) return write(db, [...rows]);

	return db.transaction(async (tx) => {
		const results: Result[] = [];

		for (let start = 0; start < rows.length; start += BATCH_ROWS) {
			results.push(...(await write(tx, rows.slice(start, start + BATCH_ROWS))));
		}

		return results;
	});
};
