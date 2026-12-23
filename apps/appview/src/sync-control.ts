import type {
	NotifyWriteHint,
	RepoChange,
	SpaceRevHint,
	SpaceSyncEngine,
} from "@colibri-social/space-sync";
import type { Logger } from "./logger.js";

export type SyncControl = {
	notifyWrite(space: string, author: string, hint?: NotifyWriteHint): void;
	notifyHostWrite(space: string, author: string, hint: NotifyWriteHint): Promise<void>;
	notifyRepoRemoved(space: string, author: string, hint: SpaceRevHint): void;
	notifySpaceDeleted(space: string): void;
	confirmSpaceDeleted(space: string): void;
	renewLapsedRegistration(space: string, spaceRev: string): void;
	sweepNewSpace(space: string): void;
	wake(space: string): void;
	publish(change: RepoChange): void;
};

export type ControlledEngine = Pick<
	SpaceSyncEngine,
	| "notifyWrite"
	| "hostNotified"
	| "notifyRepoRemoved"
	| "notifySpaceDeleted"
	| "confirmSpaceDeleted"
	| "renewLapsedRegistration"
	| "sweepSpace"
	| "wake"
	| "publish"
>;

export const localSyncControl = (
	engine: ControlledEngine,
	log: Pick<Logger, "warn">,
): SyncControl => {
	return {
		notifyWrite: (space, author, hint) => engine.notifyWrite(space, author, hint),
		notifyHostWrite: async (space, author, hint) => {
			await engine.hostNotified(author);

			engine.notifyWrite(space, author, hint);
		},
		notifyRepoRemoved: (space, author, hint) => engine.notifyRepoRemoved(space, author, hint),
		notifySpaceDeleted: (space) => engine.notifySpaceDeleted(space),
		confirmSpaceDeleted: (space) => {
			void engine
				.confirmSpaceDeleted(space)
				.catch((error: unknown) => log.warn({ space, err: error }, "space.deleteCheckFailed"));
		},
		renewLapsedRegistration: (space, spaceRev) => {
			void engine
				.renewLapsedRegistration(space, spaceRev)
				.catch((error: unknown) => log.warn({ space, err: error }, "registration.renewFailed"));
		},
		sweepNewSpace: (space) => {
			void engine
				.sweepSpace(space, { urgent: true })
				.catch((error: unknown) => log.warn({ space, error }, "sweep.failed"));
		},
		wake: (space) => engine.wake(space),
		publish: (change) => engine.publish(change),
	};
};
