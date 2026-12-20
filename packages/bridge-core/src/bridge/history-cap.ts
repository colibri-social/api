import type { HistoryConnector, HistoryLimit } from "../connector.js";
import type { BridgeCore } from "./core.js";
import type { Portal } from "./types.js";

type Gauge = {
	members: boolean;
	horizon?: number;
};

type CapDecision = {
	signature: string;
	gauge: Promise<Gauge>;
};

type CapWindow = {
	start: number;
	limit: HistoryLimit;
};

export type HistoryCapped = {
	since: string;
	limit: HistoryLimit;
};

const DAY_MS = 86_400_000;
const DEFAULT_TIERS = [30, 7, 1];
const DEFAULT_CAP_MEMBERS = 1000;
const DEFAULT_MEMBER_DAYS = 7;
const DEFAULT_CAP_MESSAGES = 10_000;

const later = (a: number | undefined, b: number | undefined): number | undefined => {
	if (a === undefined) return b;
	if (b === undefined) return a;

	return Math.max(a, b);
};

const merge = (found: Gauge, known: Gauge): Gauge => {
	const horizon = later(found.horizon, known.horizon);

	return {
		members: found.members || known.members,
		...(horizon === undefined ? {} : { horizon }),
	};
};

export class HistoryCap {
	private readonly decisions = new Map<string, CapDecision>();

	constructor(private readonly core: BridgeCore) {}

	async since(connector: HistoryConnector, parent: Portal): Promise<HistoryCapped | undefined> {
		const request = parent.backfill;

		if (!request) return undefined;

		const requestedAt = Date.parse(request.requestedAt);
		const picked = request.since ? Date.parse(request.since) : Number.NEGATIVE_INFINITY;

		if (picked >= this.floor(requestedAt)) return undefined;

		const gauge = await this.decide(connector, parent.community);
		const capped = this.window(requestedAt, gauge);

		if (!capped || capped.start <= picked) return undefined;

		return { since: new Date(capped.start).toISOString(), limit: capped.limit };
	}

	private tiers(): number[] {
		return [...(this.core.options.historyCap?.tiers ?? DEFAULT_TIERS)].sort((a, b) => b - a);
	}

	private floor(requestedAt: number): number {
		return requestedAt - (this.tiers().at(-1) ?? 0) * DAY_MS;
	}

	private window(requestedAt: number, gauge: Gauge): CapWindow | undefined {
		const cap = this.core.options.historyCap;
		const memberDays = cap?.memberDays ?? DEFAULT_MEMBER_DAYS;
		const starts = this.tiers().map((days) => requestedAt - days * DAY_MS);
		const horizon = gauge.horizon;

		const messageStart =
			horizon === undefined
				? Number.NEGATIVE_INFINITY
				: (starts.find((start) => start > horizon) ?? this.floor(requestedAt));

		const memberStart = gauge.members
			? requestedAt - memberDays * DAY_MS
			: Number.NEGATIVE_INFINITY;

		if (memberStart === Number.NEGATIVE_INFINITY && messageStart === Number.NEGATIVE_INFINITY) {
			return undefined;
		}

		return memberStart >= messageStart
			? { start: memberStart, limit: "members" }
			: { start: messageStart, limit: "messages" };
	}

	private requests(community: string): Portal[] {
		return [...this.core.byChannel.values()]
			.flat()
			.filter((portal) => portal.community === community && portal.backfill && !portal.remoteThread)
			.sort((a, b) => a.key.localeCompare(b.key));
	}

	private decide(connector: HistoryConnector, community: string): Promise<Gauge> {
		const portals = this.requests(community);

		const signature = portals
			.map((portal) => `${portal.key} ${portal.backfill?.requestedAt}`)
			.join("\n");

		const known = this.decisions.get(community);

		if (known && known.signature === signature) return known.gauge;

		const gauge = this.evaluate(connector, community, portals).then(async (found) => {
			return known ? merge(found, await known.gauge) : found;
		});

		gauge.catch(() => this.decisions.delete(community));
		this.decisions.set(community, { signature, gauge });

		return gauge;
	}

	private async evaluate(
		connector: HistoryConnector,
		community: string,
		portals: Portal[],
	): Promise<Gauge> {
		const core = this.core;
		const cap = core.options.historyCap;
		const first = portals[0];

		if (!first) return { members: false };

		const members = await core.retrying(
			async () => (await connector.remoteMemberCount?.(first.remoteSpace)) ?? 0,
		);

		const gauge: Gauge = { members: members > (cap?.members ?? DEFAULT_CAP_MEMBERS) };

		if (gauge.members) this.capped(community, "members", { members });
		if (!connector.historyHorizon) return gauge;

		const limit = cap?.messages ?? DEFAULT_CAP_MESSAGES;
		const busy: string[] = [];

		for (const portal of portals) {
			const request = portal.backfill;

			if (!request) continue;

			const found = await core.retrying(async () =>
				connector.historyHorizon?.({
					...core.location(portal),
					...(request.since ? { since: request.since } : {}),
					until: request.requestedAt,
					limit,
				}),
			);

			if (found === undefined) continue;

			gauge.horizon = Math.max(gauge.horizon ?? Number.NEGATIVE_INFINITY, Date.parse(found));
			busy.push(portal.channel);
		}

		if (busy.length > 0) this.capped(community, "messages", { channels: busy });

		return gauge;
	}

	private capped(community: string, limit: HistoryLimit, detail: Record<string, unknown>): void {
		this.core.metrics.count("backfillsCapped", { reason: limit });
		this.core.log.info({ community, reason: limit, ...detail }, "bridge.backfill.capped");
	}
}
