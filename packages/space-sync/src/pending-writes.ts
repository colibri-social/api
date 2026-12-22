import type { EngineContext } from "./engine-context.js";
import type { NotifyWriteHint, PendingWrite } from "./engine-options.js";
import type { KeyedWorkQueue } from "./queue.js";
import { decodeKey, encodeKey, laterRev } from "./repo-key.js";
import type { RepoSyncOutcome } from "./repo-sync.js";
import type { SyncTrigger } from "./types.js";

export const PENDING_WRITE_TTL_MS = 15 * 60_000;
const DEFAULT_CHASE_ATTEMPTS = 3;
const DEFAULT_CHASE_DELAYS_MS = [250, 1_000, 3_000];
const HINT_SATISFIED_WINDOW_MS = 1_000;

type SyncedOutcome = Exclude<RepoSyncOutcome, { kind: "gone" }>;

export type PendingTarget = {
	rev: string | null;
	setHashBase64: string | null;
	trigger: SyncTrigger;
	notifiedAt: number;
	attempts: number;
};

export class PendingWrites {
	private readonly targets = new Map<string, PendingTarget>();
	private readonly appliedRevs = new Map<string, string>();
	private readonly advancedAt = new Map<string, number>();
	private readonly chaseTimers = new Map<string, NodeJS.Timeout>();

	constructor(
		private readonly context: Pick<EngineContext, "options" | "log">,
		private readonly queue: KeyedWorkQueue,
	) {}

	list(): PendingWrite[] {
		return [...this.targets].map(([key, target]) => {
			const { space, author } = decodeKey(key);

			return {
				space,
				author,
				hint: {
					...(target.rev ? { rev: target.rev } : {}),
					...(target.setHashBase64 ? { setHashBase64: target.setHashBase64 } : {}),
					trigger: target.trigger,
					notifiedAt: target.notifiedAt,
				},
			};
		});
	}

	add(space: string, author: string, hint: NotifyWriteHint): void {
		const key = encodeKey(space, author);
		const rev = hint.rev ?? null;

		if (rev && this.isApplied(key, rev)) {
			this.context.log("repo.notifySkipped", { space, author, rev }, "debug");

			return;
		}

		const existing = this.targets.get(key);

		this.targets.set(key, {
			rev: laterRev(existing?.rev ?? null, rev),
			setHashBase64: hint.setHashBase64 ?? existing?.setHashBase64 ?? null,
			trigger: existing?.trigger ?? hint.trigger ?? "notify",
			notifiedAt: existing?.notifiedAt ?? hint.notifiedAt ?? Date.now(),
			attempts: existing?.attempts ?? 0,
		});

		this.cancelChase(key);
		this.queue.push(key, { urgent: (hint.trigger ?? "notify") !== "sweep" });
	}

	get(key: string): PendingTarget | undefined {
		return this.targets.get(key);
	}

	delete(key: string): void {
		this.targets.delete(key);
	}

	markApplied(key: string, rev: string): void {
		this.appliedRevs.set(key, rev);
	}

	markAdvanced(key: string, at: number): void {
		this.advancedAt.set(key, at);
	}

	forget(key: string): void {
		this.targets.delete(key);
		this.appliedRevs.delete(key);
		this.advancedAt.delete(key);
		this.cancelChase(key);
	}

	isApplied(key: string, rev: string): boolean {
		const applied = this.appliedRevs.get(key);

		return applied !== undefined && applied >= rev;
	}

	requeue(): void {
		const freshSince = Date.now() - PENDING_WRITE_TTL_MS;

		for (const [key, target] of this.targets) {
			if (target.notifiedAt < freshSince) {
				this.targets.delete(key);

				continue;
			}

			this.queue.push(key, { urgent: target.trigger !== "sweep" });
		}
	}

	settle(key: string, outcome: SyncedOutcome): void {
		const target = this.targets.get(key);

		if (!target) return;

		if (this.reached(key, target, outcome)) {
			this.targets.delete(key);

			return;
		}

		const appliedRev = outcome.appliedRev;

		const { space, author } = decodeKey(key);

		target.attempts += 1;

		if (target.attempts >= (this.context.options.maxChaseAttempts ?? DEFAULT_CHASE_ATTEMPTS)) {
			this.targets.delete(key);
			this.context.log("repo.chaseExhausted", { space, author, wanted: target.rev, appliedRev });

			return;
		}

		this.context.log(
			"repo.chasing",
			{ space, author, wanted: target.rev, appliedRev, attempt: target.attempts },
			"debug",
		);

		this.scheduleChase(key, target.attempts);
	}

	requeueAfter(key: string, delay: number): void {
		this.cancelChase(key);

		const timer = setTimeout(() => {
			this.chaseTimers.delete(key);

			this.queue.push(key, {
				urgent: (this.targets.get(key)?.trigger ?? "sweep") !== "sweep",
			});
		}, delay);

		timer.unref?.();
		this.chaseTimers.set(key, timer);
	}

	clearChases(): void {
		for (const timer of this.chaseTimers.values()) clearTimeout(timer);

		this.chaseTimers.clear();
	}

	async drain(): Promise<void> {
		await this.queue.onIdle();

		while (this.chaseTimers.size > 0) {
			await new Promise((resolve) => setTimeout(resolve, this.longestChaseDelay()));
			await this.queue.onIdle();
		}
	}

	forgetSpace(space: string): void {
		for (const key of [...this.targets.keys()]) {
			if (decodeKey(key).space === space) this.targets.delete(key);
		}

		for (const key of [...this.appliedRevs.keys()]) {
			if (decodeKey(key).space === space) this.appliedRevs.delete(key);
		}
	}

	private reached(key: string, target: PendingTarget, outcome: SyncedOutcome): boolean {
		if (target.rev) {
			return outcome.appliedRev !== null && outcome.appliedRev >= target.rev;
		}

		if (target.trigger !== "clientHint" || outcome.kind !== "unchanged") return true;

		const advanced = this.advancedAt.get(key);

		return advanced !== undefined && advanced >= target.notifiedAt - HINT_SATISFIED_WINDOW_MS;
	}

	private chaseDelays(): readonly number[] {
		return this.context.options.chaseDelaysMs ?? DEFAULT_CHASE_DELAYS_MS;
	}

	private longestChaseDelay(): number {
		return Math.max(0, ...this.chaseDelays());
	}

	private scheduleChase(key: string, attempt: number): void {
		const delays = this.chaseDelays();

		this.requeueAfter(key, delays[Math.min(attempt, delays.length) - 1] ?? 0);
	}

	private cancelChase(key: string): void {
		const timer = this.chaseTimers.get(key);

		if (timer) clearTimeout(timer);

		this.chaseTimers.delete(key);
	}
}
