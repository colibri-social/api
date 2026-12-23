import type { SuppressionDeps } from "@colibri-social/projections";
import type { BaseContext } from "./context-base.js";

export const labelReads = (ctx: BaseContext): SuppressionDeps => {
	return {
		db: ctx.database.db,
		tables: ctx.database.tables,
		movedCache: ctx.movedCache,
	};
};
