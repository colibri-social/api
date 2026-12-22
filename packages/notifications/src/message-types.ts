import type { NotificationKind, Schema } from "@colibri-social/appview-db";

export type IndexMessageInput = {
	space: string;
	community: string;
	author: string;
	rkey: string;
	placement?: string;
	facets: unknown[] | null;
	parentAuthor: string | null;
	parentRkey: string | null;
	edited?: boolean;
};

export type IndexedNotificationRow = Schema["notifications"]["$inferSelect"];

export type Recipient = { did: string; kind: NotificationKind; mentionRole: string | null };
