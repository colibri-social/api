import type { SpaceSyncEngine, SyncStore } from "@colibri-social/space-sync";
import type { Logger } from "./logger.js";

export type IdleCatchUpOptions = {
	engine: Pick<SpaceSyncEngine, "isIdle" | "sweepSpace">;
	store: Pick<SyncStore, "listSpaces" | "sweepEligible">;
	log: Pick<Logger, "info" | "warn">;
	signal: AbortSignal;
	windowMs?: number;
};

const WINDOW_MS = 10 * 60_000;
const MAX_CONCURRENT = 4;

const waitUntil = (time: number, signal: AbortSignal): Promise<void> => {
	const delay = time - Date.now();

	if (delay <= 0 || signal.aborted) return Promise.resolve();

	return new Promise((resolve) => {
		const finish = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", finish);
			resolve();
		};

		const timer = setTimeout(finish, delay);

		timer.unref();
		signal.addEventListener("abort", finish);
	});
};

export const catchUpIdleSpaces = async ({
	engine,
	store,
	log,
	signal,
	windowMs = WINDOW_MS,
}: IdleCatchUpOptions): Promise<void> => {
	if (signal.aborted) return;

	const startedAt = Date.now();
	const spaces = (await store.listSpaces()).filter(({ uri }) => engine.isIdle(uri));
	const queue = spaces.entries();
	let checked = 0;

	const check = async (space: string): Promise<void> => {
		if (!engine.isIdle(space)) return;
		if ((await store.sweepEligible?.(space)) === false || signal.aborted) return;

		await engine.sweepSpace(space);
		checked += 1;
	};

	const work = async (): Promise<void> => {
		for (const [index, { uri }] of queue) {
			await waitUntil(startedAt + (index * windowMs) / spaces.length, signal);

			if (signal.aborted) return;

			await check(uri).catch((error: unknown) => {
				if (!signal.aborted) log.warn({ space: uri, error }, "sweep.failed");
			});
		}
	};

	await Promise.all(Array.from({ length: MAX_CONCURRENT }, work));

	if (signal.aborted) return;

	log.info(
		{ spaces: spaces.length, checked, tookMs: Date.now() - startedAt },
		"sync.idleSpacesChecked",
	);
};
