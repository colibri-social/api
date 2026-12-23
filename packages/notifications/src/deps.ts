import type { Queryable, Schema } from "@colibri-social/appview-db";
import type { MovedCache } from "@colibri-social/projections";

export type NotificationDeps = {
	db: Queryable;
	tables: Schema;
	now: () => string;
	mayRead: (space: string, did: string) => Promise<boolean>;
	usesOtherAppviews?: (dids: readonly string[]) => Promise<ReadonlySet<string>>;
	labelSources?: (community: string) => Promise<string[]>;
	movedCache?: MovedCache;
	threadPinged?: (space: string, dids: readonly string[]) => Promise<void>;
};
