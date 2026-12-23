import { SpanStatusCode, trace } from "@opentelemetry/api";
import type { EngineContext } from "./engine-context.js";
import { rateLimitDelayMs } from "./host-backoff.js";
import type { PendingTarget, PendingWrites } from "./pending-writes.js";
import type { SpaceRegistrations } from "./registrations.js";
import type { RepoHosts } from "./repo-hosts.js";
import { decodeKey } from "./repo-key.js";
import type { RepoSync } from "./repo-sync.js";
import { hostIncompatibility, signalsSpacesUnsupported } from "./sync-errors.js";
import type { ChangeTiming } from "./types.js";

const HOST_PARK_FAILURES = 3;

const tracer = trace.getTracer("colibri-space-sync");

const backoffFor = (failures: number, maxMs: number) => {
	return Math.min(maxMs, 2 ** Math.min(failures, 30) * 1000);
};

export type WorkerParts = {
	hosts: RepoHosts;
	registrations: SpaceRegistrations;
	repos: Pick<RepoSync, "sync">;
	writes: PendingWrites;
};

export class RepoWorker {
	constructor(
		private readonly context: EngineContext,
		private readonly parts: WorkerParts,
	) {}

	run(key: string): Promise<void> {
		const { space, author } = decodeKey(key);

		return tracer.startActiveSpan(
			"space.syncRepo",
			{ attributes: { "space.uri": space, "repo.did": author } },
			async (span) => {
				try {
					return await this.syncRepo(key, space, author);
				} catch (error) {
					span.setStatus({ code: SpanStatusCode.ERROR });

					throw error;
				} finally {
					span.end();
				}
			},
		);
	}

	private async syncRepo(key: string, space: string, author: string): Promise<void> {
		const target = this.parts.writes.get(key);
		const startedAt = Date.now();

		if (target?.rev && this.parts.writes.isApplied(key, target.rev)) {
			this.parts.writes.delete(key);
			this.context.log("repo.notifySkipped", { space, author, rev: target.rev }, "debug");

			return;
		}

		if (await this.isHosted(space, author)) {
			this.parts.writes.delete(key);
			this.context.log("repo.hostedSkipped", { space, author }, "debug");

			return;
		}

		if (await this.parts.hosts.isParked(author)) {
			this.parts.writes.delete(key);
			this.context.log("repo.hostParkedSkipped", { space, author }, "debug");

			return;
		}

		if (await this.context.options.isBlocked?.(author)) {
			this.parts.writes.delete(key);
			await this.dropBlocked(space, author);

			return;
		}

		if (await this.parts.registrations.isBlocked(space)) {
			this.parts.writes.delete(key);

			return;
		}

		if (this.parts.registrations.isDormant(space)) {
			this.parts.writes.delete(key);
			this.context.log("repo.dormantSkipped", { space, author }, "debug");

			return;
		}

		const backedOffMs = await this.parts.hosts.backoffMs(author);

		if (backedOffMs > 0) {
			this.context.log(
				"repo.hostRateLimitedSkipped",
				{ space, author, retryInMs: backedOffMs },
				"debug",
			);

			this.parts.writes.requeueAfter(key, backedOffMs);

			return;
		}

		try {
			const outcome = await this.parts.repos.sync(space, author);
			const committedAt = Date.now();

			if (outcome.kind === "gone") {
				this.context.forgetRepo(space, author);
				this.context.emit("repoGone", space, author);

				return;
			}

			if (outcome.appliedRev) this.parts.writes.markApplied(key, outcome.appliedRev);

			if (outcome.kind === "advanced" || outcome.kind === "recovered") {
				this.parts.writes.markAdvanced(key, committedAt);

				this.context.emit("changed", {
					...outcome.change,
					timing: this.timingFor(target, startedAt, committedAt),
				});
			}

			this.context.log(
				"repo.synced",
				{
					space,
					author,
					trigger: target?.trigger ?? "sweep",
					outcome: outcome.kind,
					appliedRev: outcome.appliedRev,
					queueMs: target ? startedAt - target.notifiedAt : null,
					syncMs: committedAt - startedAt,
				},
				"debug",
			);

			this.parts.writes.settle(key, outcome);
		} catch (error) {
			const rateLimitMs = rateLimitDelayMs(error);

			if (rateLimitMs !== null) {
				await this.backOffHost(key, space, author, rateLimitMs);

				return;
			}

			this.parts.writes.delete(key);

			if (await this.parts.registrations.park(space, error)) return;

			await this.recordFailure(space, author, error);

			throw error;
		}
	}

	private async isHosted(space: string, author: string): Promise<boolean> {
		if (!this.context.options.store.isHosted) return false;

		return this.context.options.store.isHosted(space, author);
	}

	private async dropBlocked(space: string, author: string): Promise<void> {
		this.context.log("repo.hostBlockedSkipped", { space, author }, "debug");

		if (!(await this.context.options.store.loadCursor(space, author))) return;

		await this.context.removeRepo(space, author);
	}

	private async backOffHost(
		key: string,
		space: string,
		author: string,
		delayMs: number,
	): Promise<void> {
		const host = await this.parts.hosts.hostOf(author);
		const started = host !== null && this.parts.hosts.backoff.hit(host, delayMs);

		this.context.log(
			"repo.hostRateLimited",
			{ space, author, host, retryInMs: delayMs },
			started ? "warn" : "debug",
		);

		this.parts.writes.requeueAfter(key, delayMs);
	}

	private timingFor(
		target: PendingTarget | undefined,
		startedAt: number,
		committedAt: number,
	): ChangeTiming {
		return {
			trigger: target?.trigger ?? "sweep",
			notifiedAt: target?.notifiedAt ?? null,
			startedAt,
			committedAt,
		};
	}

	private async recordFailure(space: string, author: string, error: unknown): Promise<void> {
		const cursor = await this.context.options.store.loadCursor(space, author);
		const failures = (cursor?.consecutiveFailures ?? 0) + 1;

		await this.context.options.store.saveCursor({
			space,
			author,
			appliedRev: cursor?.appliedRev ?? null,
			setHashBase64: cursor?.setHashBase64 ?? null,
			state: "error",
			consecutiveFailures: failures,
			retryAfter: new Date(
				this.context.now().getTime() +
					backoffFor(failures, this.context.options.maxBackoffMs ?? 3_600_000),
			),
		});

		const unsupported = signalsSpacesUnsupported(error);
		const incompatibility = hostIncompatibility(error);
		const quiet = unsupported || incompatibility !== null;

		this.context.log(
			"repo.syncFailed",
			{ space, author, failures, error },
			quiet ? "debug" : "warn",
		);

		if (unsupported) this.reportUnsupported(space, author);

		if (incompatibility !== null && failures >= HOST_PARK_FAILURES) {
			await this.parts.hosts.park(space, author, incompatibility, error);
		}
	}

	private reportUnsupported(space: string, author: string): void {
		const store = this.context.options.store;

		if (!store.spacesUnsupported) return;

		void this.context.options.hosts
			.hostFor(author)
			.then((host) => store.spacesUnsupported?.(space, author, host))
			.catch((error: unknown) =>
				this.context.log("spacesUnsupported.failed", { space, author, error }),
			);
	}
}
