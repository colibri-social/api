import { RENEWAL_TTL_MS } from "../open-renewals.js";
import type { SyncControl } from "../sync-control.js";
import type { ThreadLink } from "./link.js";
import { reviveCids } from "./revive-cids.js";

const HOST_WRITE_TIMEOUT_MS = 10_000;

export const syncControlOver = (link: ThreadLink<SyncControl>): SyncControl => {
	return {
		notifyWrite: (space, author, hint) => link.send("notifyWrite", space, author, hint),
		notifyHostWrite: (space, author, hint) => {
			return link.request("notifyHostWrite", [space, author, hint], HOST_WRITE_TIMEOUT_MS);
		},
		notifyRepoRemoved: (space, author, hint) => {
			link.send("notifyRepoRemoved", space, author, hint);
		},
		notifySpaceDeleted: (space) => link.send("notifySpaceDeleted", space),
		confirmSpaceDeleted: (space) => link.send("confirmSpaceDeleted", space),
		renewLapsedRegistration: (space, spaceRev) => {
			return link.request("renewLapsedRegistration", [space, spaceRev], RENEWAL_TTL_MS);
		},
		sweepNewSpace: (space) => link.send("sweepNewSpace", space),
		wake: (space) => link.send("wake", space),
		identityChanged: (did) => link.send("identityChanged", did),
		publish: (change) => link.send("publish", change),
	};
};

export const syncControlHandlers = (control: SyncControl): SyncControl => {
	return { ...control, publish: (change) => control.publish(reviveCids(change)) };
};
