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
	renewLapsedRegistration(space: string, spaceRev: string): Promise<void>;
	sweepNewSpace(space: string): void;
	wake(space: string): void;
	identityChanged(did: string): void;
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
	| "identityChanged"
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
			return engine
				.renewLapsedRegistration(space, spaceRev)
				.catch((error: unknown) => log.warn({ space, err: error }, "registration.renewFailed"));
		},
		sweepNewSpace: (space) => {
			void engine
				.sweepSpace(space, { urgent: true })
				.catch((error: unknown) => log.warn({ space, error }, "sweep.failed"));
		},
		wake: (space) => engine.wake(space),
		identityChanged: (did) => engine.identityChanged(did),
		publish: (change) => engine.publish(change),
	};
};

export type RoutedSyncControl = {
	control: SyncControl;
	route: (target: SyncControl | null) => void;
};

export const routedSyncControl = (local: SyncControl): RoutedSyncControl => {
	let target = local;

	return {
		control: {
			notifyWrite: (...args) => target.notifyWrite(...args),
			notifyHostWrite: (...args) => target.notifyHostWrite(...args),
			notifyRepoRemoved: (...args) => target.notifyRepoRemoved(...args),
			notifySpaceDeleted: (...args) => target.notifySpaceDeleted(...args),
			confirmSpaceDeleted: (...args) => target.confirmSpaceDeleted(...args),
			renewLapsedRegistration: (...args) => target.renewLapsedRegistration(...args),
			sweepNewSpace: (...args) => target.sweepNewSpace(...args),
			wake: (...args) => target.wake(...args),
			identityChanged: (...args) => target.identityChanged(...args),
			publish: (...args) => target.publish(...args),
		},
		route: (next) => {
			target = next ?? local;
		},
	};
};
