import { COLLECTIONS } from "@colibri-social/lexicons";
import { type PlacedMessage, recordedPlacement } from "@colibri-social/projections";
import type { BaseContext } from "./context-base.js";

type NewMessage = PlacedMessage & { community: string; placement: string };

const placementRecord = (message: Pick<NewMessage, "author" | "rkey">) => {
	return {
		$type: COLLECTIONS.messagePlacement,
		subject: { did: message.author, rkey: message.rkey },
	};
};

export const recordPlacement = async (ctx: BaseContext, message: NewMessage): Promise<void> => {
	if (await recordedPlacement(ctx.database, message)) return;
	if (!(await ctx.credentials.has(message.community))) return;

	const write = {
		space: message.space,
		collection: COLLECTIONS.messagePlacement,
		rkey: message.placement,
		record: placementRecord(message),
	};

	await ctx.writer.put(message.community, write, { mirror: false });
};
