import type { SuppressionDeps } from "@colibri-social/projections";
import type { AppContext } from "./context.js";

export const labelReads = (ctx: AppContext): SuppressionDeps => {
	return {
		db: ctx.database.db,
		tables: ctx.database.tables,
		movedCache: ctx.movedCache,
	};
};
