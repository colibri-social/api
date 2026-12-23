import { ExpiringMap } from "@colibri-social/community";

type Renew = (space: string, spaceRev: string) => unknown;

type Renewal = {
	space: string;
	spaceRev: string;
};

export type OpenRenewals = {
	hold(space: string, spaceRev: string): void;
	track(space: string, spaceRev: string, work: Promise<void>): Promise<void>;
	applyTo(renew: Renew): number;
};

export const RENEWAL_TTL_MS = 10 * 60_000;

const MAX_ENTRIES = 10_000;

export const createOpenRenewals = (now: () => number = Date.now): OpenRenewals => {
	const open = new ExpiringMap<Renewal>({
		ttlMs: RENEWAL_TTL_MS,
		maxEntries: MAX_ENTRIES,
		now,
	});

	return {
		hold: (space, spaceRev) => open.set(space, { space, spaceRev }),
		track: async (space, spaceRev, work) => {
			const renewal = { space, spaceRev };

			open.set(space, renewal);

			const finished = await work.then(
				() => true,
				() => false,
			);

			if (finished && open.get(space) === renewal) open.delete(space);
		},
		applyTo: (renew) => {
			const renewals = open.takeAll();

			for (const { space, spaceRev } of renewals) void renew(space, spaceRev);

			return renewals.length;
		},
	};
};
