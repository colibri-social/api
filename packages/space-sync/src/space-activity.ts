import type { IdlePolicy } from "./engine-options.js";
import { spreadFraction } from "./repo-key.js";

export class SpaceActivity {
	private readonly activeAt = new Map<string, number>();
	private readonly sweptAt = new Map<string, number>();

	constructor(
		private readonly policy: IdlePolicy | undefined,
		private readonly now: () => Date,
	) {}

	isIdle(space: string): boolean {
		const policy = this.policy;

		if (!policy) return false;

		const activeAt = this.activeAt.get(space);

		return activeAt === undefined || this.now().getTime() - activeAt >= policy.idleAfterMs;
	}

	markActive(space: string): void {
		if (this.policy) this.activeAt.set(space, this.now().getTime());
	}

	sweepDue(space: string): boolean {
		const policy = this.policy;

		if (!policy || !this.isIdle(space)) return true;

		const now = this.now().getTime();
		let sweptAt = this.sweptAt.get(space);

		if (sweptAt === undefined) {
			sweptAt = now - spreadFraction(space) * policy.idleSweepIntervalMs;
			this.sweptAt.set(space, sweptAt);
		}

		return now - sweptAt >= policy.idleSweepIntervalMs;
	}

	markSwept(space: string): void {
		this.sweptAt.set(space, this.now().getTime());
	}

	forget(space: string): void {
		this.activeAt.delete(space);
		this.sweptAt.delete(space);
	}
}
