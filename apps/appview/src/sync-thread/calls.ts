import type { AuthzChange } from "@colibri-social/projections";
import type { SyncControl } from "../sync-control.js";
import type { ThreadLink } from "./link.js";

export type SyncThreadCalls = SyncControl & {
	authzChanged: (change: AuthzChange) => void;
	credentialsChanged: (community: string) => void;
	ping: () => void;
	stop: () => Promise<void>;
};

export type MainThreadCalls = {
	ready: () => void;
	primaryConfirmed: () => Promise<boolean>;
	credentialsChanged: (community: string) => void;
	spaceDeleted: (space: string) => void;
};

const PRIMARY_ANSWER_MS = 5_000;

export const primaryConfirmedOver = (
	link: Pick<ThreadLink<MainThreadCalls>, "request">,
	timeoutMs = PRIMARY_ANSWER_MS,
) => {
	return (): Promise<boolean> => {
		return link.request("primaryConfirmed", [], timeoutMs).catch(() => false);
	};
};
