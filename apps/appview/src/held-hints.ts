import { ExpiringMap } from "@colibri-social/community";
import type { NotifyWriteHint, PendingWrite } from "@colibri-social/space-sync";
import type { AppContext } from "./context.js";

export type HeldHints = {
	hold(space: string, author: string, hint: NotifyWriteHint): void;
	applyTo(sync: Pick<AppContext["sync"], "notifyWrite">): number;
};

const HOLD_MS = 60_000;
const MAX_ENTRIES = 10_000;

export const createHeldHints = (
	now: () => number = Date.now,
	ttlMs: number = HOLD_MS,
): HeldHints => {
	const held = new ExpiringMap<PendingWrite>({ ttlMs, maxEntries: MAX_ENTRIES, now });

	return {
		hold: (space, author, hint) => {
			const key = `${space} ${author}`;

			held.set(key, { space, author, hint: { ...held.get(key)?.hint, ...hint } });
		},
		applyTo: (sync) => {
			const writes = held.takeAll();

			for (const { space, author, hint } of writes) sync.notifyWrite(space, author, hint);

			return writes.length;
		},
	};
};
