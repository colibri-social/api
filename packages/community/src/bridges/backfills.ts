import { and, eq } from "drizzle-orm";
import type { BridgesCore } from "./core.js";
import {
	type BackfillReportInput,
	type BridgeBackfill,
	BridgeError,
	type BridgeRegistration,
} from "./types.js";

export class BridgeBackfills {
	constructor(private readonly core: BridgesCore) {}

	async reportBackfill(bridge: string, input: BackfillReportInput): Promise<void> {
		const registration = await this.core.held(bridge, input);
		const link = registration.links.find((entry) => entry.channel === input.channel);

		if (!link) {
			throw new BridgeError("channelNotLinked", "that channel is not linked to this registration");
		}

		if (link.backfill?.requestedAt !== input.requestedAt) {
			throw new BridgeError(
				"backfillNotRequested",
				"that history import is not the one an admin asked for",
			);
		}

		const { db, tables } = this.core.deps;

		const row = {
			community: input.community,
			registration: input.registration,
			channel: input.channel,
			requestedAt: input.requestedAt,
			state: input.state,
			imported: input.imported,
			from: input.from,
			until: input.until,
			reached: input.reached ?? null,
			failure: input.failure ?? null,
			limit: input.limit ?? null,
			updatedAt: this.core.now().toISOString(),
		};

		await db
			.insert(tables.bridgeBackfills)
			.values(row)
			.onConflictDoUpdate({
				target: [
					tables.bridgeBackfills.community,
					tables.bridgeBackfills.registration,
					tables.bridgeBackfills.channel,
				],
				set: row,
			});
	}

	async backfills(registration: BridgeRegistration): Promise<BridgeBackfill[]> {
		const { db, tables } = this.core.deps;

		const rows = await db
			.select()
			.from(tables.bridgeBackfills)
			.where(
				and(
					eq(tables.bridgeBackfills.community, registration.community),
					eq(tables.bridgeBackfills.registration, registration.id),
				),
			);

		return rows.filter((row) =>
			registration.links.some(
				(link) => link.channel === row.channel && link.backfill?.requestedAt === row.requestedAt,
			),
		);
	}
}
