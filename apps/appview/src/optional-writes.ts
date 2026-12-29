import { switchesPrimary } from "@colibri-social/appview-db";
import type { Logger } from "./logger.js";

const STUCK_AFTER_MS = 2_000;

const PAUSE_MS = 30_000;

export type OptionalWritesOptions = {
	log: Pick<Logger, "info" | "warn">;
	now?: () => number;
	stuckAfterMs?: number;
	pauseMs?: number;
};

export type OptionalWrites = {
	run: (write: () => Promise<unknown>) => Promise<boolean>;
};

const rootCause = (error: unknown): unknown => {
	let current = error;

	while (current instanceof Error && current.cause !== undefined) {
		current = current.cause;
	}

	return current;
};

export const createOptionalWrites = ({
	log,
	now = Date.now,
	stuckAfterMs = STUCK_AFTER_MS,
	pauseMs = PAUSE_MS,
}: OptionalWritesOptions): OptionalWrites => {
	const running = new Set<{ startedAt: number }>();
	let pausedUntil = 0;
	let paused = false;
	let skipped = 0;

	const primaryStuck = (): boolean => {
		const oldest = running.values().next().value;

		return oldest !== undefined && now() - oldest.startedAt >= stuckAfterMs;
	};

	const skips = (): boolean => {
		if (now() < pausedUntil || primaryStuck()) {
			if (!paused) log.warn({}, "optionalWrites.paused");

			paused = true;
			skipped += 1;

			return true;
		}

		if (paused) log.info({ skipped }, "optionalWrites.resumed");

		paused = false;
		skipped = 0;

		return false;
	};

	return {
		run: async (write) => {
			if (skips()) return false;

			const entry = { startedAt: now() };

			running.add(entry);

			try {
				await write();

				return true;
			} catch (error) {
				const slow = now() - entry.startedAt >= stuckAfterMs;

				if (slow || switchesPrimary(rootCause(error))) pausedUntil = now() + pauseMs;

				throw error;
			} finally {
				running.delete(entry);
			}
		},
	};
};
