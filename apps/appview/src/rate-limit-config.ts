import type { BurstWindow } from "@colibri-social/projections";
import { z } from "zod";

const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000 };

const WINDOW = /^(\d+)(s|m|h):(\d+)\/(\d+)\/(\d+)$/;

export const DEFAULT_MESSAGE_LIMITS =
	"1s:5/8/10,10s:15/25/40,30s:30/50/80,1m:45/80/120,1h:600/1000/1500";

export const DEFAULT_REACTION_LIMITS =
	"1s:10/15/20,10s:30/50/80,30s:60/100/160,1m:90/160/240,1h:1200/2000/3000";

const parseWindow = (entry: string): BurstWindow | null => {
	const match = WINDOW.exec(entry.trim());

	if (!match) return null;

	const [, amount, unit, channel, space, global] = match;

	return {
		ms: Number(amount) * (UNIT_MS[unit as string] as number),
		channel: Number(channel),
		space: Number(space),
		global: Number(global),
	};
};

export const burstWindows = (fallback: string) => {
	return z
		.string()
		.trim()
		.default(fallback)
		.transform((value, context) => {
			if (value === "" || value === "off") return [];

			const windows = value.split(",").map(parseWindow);

			if (windows.some((window) => window === null)) {
				context.addIssue({
					code: "custom",
					message: "expected windows like 1s:5/8/10,1m:45/80/120 (channel/space/global)",
				});

				return z.NEVER;
			}

			return windows as BurstWindow[];
		});
};
