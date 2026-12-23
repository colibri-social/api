import { isThreadSpaceType, spaceTypeOf } from "@colibri-social/lexicons";
import { honoredLabelers, movedInto } from "@colibri-social/projections";
import { and, eq, inArray } from "drizzle-orm";
import type { NotificationDeps } from "./deps.js";
import type { IndexMessageInput } from "./message-types.js";

const membersWantingEveryMessage = async (
	deps: NotificationDeps,
	community: string,
): Promise<string[]> => {
	const { actorSettings, members, spaceNotifications } = deps.tables;

	const wantingEverywhere = deps.db
		.select({ did: actorSettings.did })
		.from(actorSettings)
		.where(eq(actorSettings.notificationLevel, "all"));

	const wantingHere = deps.db
		.select({ did: spaceNotifications.did })
		.from(spaceNotifications)
		.where(and(eq(spaceNotifications.community, community), eq(spaceNotifications.level, "all")));

	const rows = await deps.db
		.select({ did: members.did })
		.from(members)
		.where(
			and(
				eq(members.community, community),
				inArray(members.did, wantingEverywhere.union(wantingHere)),
			),
		);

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
	const [followRows, posterRows, leftRows, movedRows, pingedRows] = await Promise.all([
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
		deps.db
			.selectDistinct({ did: deps.tables.messagePings.recipient })
			.from(deps.tables.messagePings)
			.where(eq(deps.tables.messagePings.space, space)),
	]);

	const left = new Set(leftRows.map((row) => row.did));

	const staying = [...posterRows, ...movedRows, ...pingedRows].filter((row) => !left.has(row.did));

	return [...new Set([...followRows, ...staying].map((row) => row.did))];
};

export const plainMessageAudience = (deps: NotificationDeps, message: IndexMessageInput) => {
	return isThreadMessage(message)
		? threadAudienceDids(deps, message.space, message.community)
		: membersWantingEveryMessage(deps, message.community);
};
