import { isThreadSpaceType, spaceTypeOf } from "@colibri-social/lexicons";
import { honoredLabelers, movedInto } from "@colibri-social/projections";
import { eq } from "drizzle-orm";
import type { NotificationDeps } from "./deps.js";
import type { IndexMessageInput } from "./message-types.js";

const allMemberDids = async (deps: NotificationDeps, community: string): Promise<string[]> => {
	const rows = await deps.db
		.select({ did: deps.tables.members.did })
		.from(deps.tables.members)
		.where(eq(deps.tables.members.community, community));

	return rows.map((row) => row.did);
};

export const isThreadMessage = (message: IndexMessageInput) => {
	return isThreadSpaceType(spaceTypeOf(message.space) ?? "");
};

const movedInAuthors = async (
	deps: NotificationDeps,
	space: string,
	community: string,
): Promise<{ did: string }[]> => {
	const sources = await honoredLabelers(deps, community);
	const moved = await movedInto(deps, space, sources);

	return moved.map((message) => ({ did: message.author }));
};

const threadAudienceDids = async (
	deps: NotificationDeps,
	space: string,
	community: string,
): Promise<string[]> => {
	const [followRows, posterRows, leftRows, movedRows] = await Promise.all([
		deps.db
			.select({ did: deps.tables.threadFollows.did })
			.from(deps.tables.threadFollows)
			.where(eq(deps.tables.threadFollows.space, space)),
		deps.db
			.selectDistinct({ did: deps.tables.messages.author })
			.from(deps.tables.messages)
			.where(eq(deps.tables.messages.space, space)),
		deps.db
			.select({ did: deps.tables.leftThreads.did })
			.from(deps.tables.leftThreads)
			.where(eq(deps.tables.leftThreads.space, space)),
		movedInAuthors(deps, space, community),
	]);

	const left = new Set(leftRows.map((row) => row.did));
	const stayingPosters = [...posterRows, ...movedRows].filter((row) => !left.has(row.did));

	return [...new Set([...followRows, ...stayingPosters].map((row) => row.did))];
};

export const plainMessageAudience = (deps: NotificationDeps, message: IndexMessageInput) => {
	return isThreadMessage(message)
		? threadAudienceDids(deps, message.space, message.community)
		: allMemberDids(deps, message.community);
};
