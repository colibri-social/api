import { REPO_REMOVED_TYPE, type WriterEntry } from "@colibri-social/space";
import type { EngineContext } from "./engine-context.js";
import type { NotifyWriteHint } from "./engine-options.js";
import type { SpaceRegistrations } from "./registrations.js";
import { laterRev } from "./repo-key.js";
import { isSpaceDeleted } from "./sync-errors.js";

export class SpaceRevisions {
	private readonly spaceRevs = new Map<string, string>();
	private readonly catchingUp = new Set<string>();

	constructor(
		private readonly context: EngineContext,
		private readonly registrations: SpaceRegistrations,
		private readonly notifyWrite: (space: string, author: string, hint: NotifyWriteHint) => void,
	) {}

	get(space: string): string | undefined {
		return this.spaceRevs.get(space);
	}

	set(space: string, spaceRev: string): void {
		this.spaceRevs.set(space, spaceRev);
	}

	forget(space: string): void {
		this.spaceRevs.delete(space);
	}

	track(space: string, spaceRev: string, prevSpaceRev?: string): void {
		const checkpoint = this.spaceRevs.get(space);

		if (checkpoint === undefined) {
			if (!prevSpaceRev) this.spaceRevs.set(space, spaceRev);

			return;
		}

		if (spaceRev <= checkpoint) return;

		if (prevSpaceRev && prevSpaceRev <= checkpoint) {
			this.spaceRevs.set(space, spaceRev);

			return;
		}

		this.context.log("space.revGap", { space, checkpoint, prevSpaceRev, spaceRev }, "debug");
		void this.catchUp(space);
	}

	check(space: string, spaceRev: string): void {
		const checkpoint = this.spaceRevs.get(space);

		if (checkpoint === undefined || spaceRev <= checkpoint) return;

		this.context.log("space.revGap", { space, checkpoint, spaceRev }, "debug");
		void this.catchUp(space);
	}

	async catchUp(space: string): Promise<void> {
		if (this.catchingUp.has(space)) return;

		this.catchingUp.add(space);

		try {
			let latest = this.spaceRevs.get(space) ?? null;

			for await (const entry of this.context.options.client.allWriters(
				space,
				latest ?? undefined,
			)) {
				latest = laterRev(latest, entry.spaceRev);
				await this.applyWriter(space, entry);
			}

			if (latest) this.spaceRevs.set(space, latest);
		} catch (error) {
			if (isSpaceDeleted(error)) {
				await this.context.dropSpace(space);

				return;
			}

			if (await this.registrations.park(space, error)) return;

			this.context.log("catchUp.failed", { space, error });
		} finally {
			this.catchingUp.delete(space);
		}
	}

	private applyWriter(space: string, entry: WriterEntry): Promise<void> {
		if (entry.$type === REPO_REMOVED_TYPE) return this.context.removeRepo(space, entry.repo);

		this.notifyWrite(space, entry.repo, { rev: entry.repoRev, trigger: "sweep" });

		return Promise.resolve();
	}
}
