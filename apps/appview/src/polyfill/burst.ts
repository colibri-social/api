import type { Queryable } from "@colibri-social/appview-db";
import { COLLECTIONS } from "@colibri-social/lexicons";
import {
	type AdmittedRows,
	type BurstHit,
	burstHit,
	type RecordRef,
	spaceContextFor,
} from "@colibri-social/projections";
import type { ParsedSpaceRef } from "@colibri-social/space";
import { RetryLaterError } from "../xrpc-errors.js";
import type { PolyfillDeps } from "./state.js";

const TOO_FAST = "You're sending messages too fast. Wait a moment, then send again.";

const ROWS: ReadonlyMap<string, AdmittedRows> = new Map<string, AdmittedRows>([
	[COLLECTIONS.message, "messages"],
	[COLLECTIONS.reaction, "reactions"],
]);

export type BurstCandidate = {
	kind: "create" | "update" | "delete";
	collection: string;
	rkey: string;
};

export class BurstGuard {
	private readonly pending = new Map<AdmittedRows, number>();

	constructor(
		private readonly deps: PolyfillDeps,
		private readonly db: Queryable,
		private readonly space: ParsedSpaceRef,
		private readonly author: string,
	) {}

	check = async (write: BurstCandidate): Promise<void> => {
		const rows = ROWS.get(write.collection);
		const windows = rows ? this.deps.projections.burstLimits?.[rows] : undefined;
		const context = spaceContextFor(this.space.uri);

		if (write.kind !== "create" || !rows || !windows || !context) return;
		if (this.author === context.authority) return;

		const pending = this.pending.get(rows) ?? 0;

		const ref: RecordRef = {
			space: context,
			author: this.author,
			collection: write.collection,
			rkey: write.rkey,
			cid: "",
		};

		const hit = await burstHit(
			{ db: this.db, tables: this.deps.database.tables },
			rows,
			ref,
			windows,
			pending,
		);

		this.pending.set(rows, pending + 1);

		if (hit) throw this.refuse(ref, hit);
	};

	private refuse = (ref: RecordRef, hit: BurstHit): RetryLaterError => {
		this.deps.rateLimited?.(ref, hit);

		const now = (this.deps.now?.() ?? new Date()).getTime();
		const seconds = Math.max(1, Math.ceil((hit.freesAt - now) / 1000));

		return new RetryLaterError(TOO_FAST, "RateLimitExceeded", seconds);
	};
}
