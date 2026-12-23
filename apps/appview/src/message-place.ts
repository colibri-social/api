import { COLLECTIONS, LABEL_VALUES } from "@colibri-social/lexicons";
import { honoredLabelers, messageRefKey, movedDestinations } from "@colibri-social/projections";
import { parseSpaceRef } from "@colibri-social/space";
import { labelEvent } from "./announce.js";
import type { BaseContext } from "./context-base.js";
import { labelReads } from "./label-reads.js";

type LabelSubject = { did: string; collection: string; rkey: string };

type MessageLabel = {
	event: "create" | "negate";
	space: string;
	src: string;
	val: string;
};

const destinationsFrom = async (ctx: BaseContext, space: string): Promise<Map<string, string>> => {
	const reads = labelReads(ctx);
	const sources = await honoredLabelers(reads, parseSpaceRef(space).authority);

	return movedDestinations(reads, space, sources);
};

export const messagePlace = async (
	ctx: BaseContext,
	space: string,
	message: { did: string; rkey: string },
): Promise<string> => {
	const destinations = await destinationsFrom(ctx, space);

	return destinations.get(messageRefKey(message.did, message.rkey)) ?? space;
};

export const announceLabels = async (
	ctx: BaseContext,
	{ event, space, src, val }: MessageLabel,
	subjects: readonly LabelSubject[],
): Promise<void> => {
	for (const subject of subjects) {
		ctx.announce.toChannel(space, labelEvent(event, space, src, subject, val));
	}

	if (val === LABEL_VALUES.moved) return;

	const messages = subjects.filter((subject) => subject.collection === COLLECTIONS.message);

	if (messages.length === 0) return;

	const destinations = await destinationsFrom(ctx, space);

	for (const subject of messages) {
		const place = destinations.get(messageRefKey(subject.did, subject.rkey));

		if (place) ctx.announce.toChannel(place, labelEvent(event, place, src, subject, val));
	}
};
