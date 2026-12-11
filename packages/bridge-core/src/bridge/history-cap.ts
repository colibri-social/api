import type { HistoryConnector } from "../connector.js";
import type { BridgeCore } from "./core.js";
import type { Portal } from "./types.js";

type CapReason = "members" | "messages";

type CapDecision = {
	signature: string;
	reason: Promise<CapReason | undefined>;
};

const DAY_MS = 86_400_000;
const DEFAULT_CAP_DAYS = 7;
const DEFAULT_CAP_MEMBERS = 1000;
const DEFAULT_CAP_MESSAGES = 10_000;

export class HistoryCap {
	private readonly decisions = new Map<string, CapDecision>();

	constructor(private readonly core: BridgeCore) {}

	async since(connector: HistoryConnector, parent: Portal): Promise<string | undefined> {
		const request = parent.backfill;

		if (!request) return undefined;

		const earliest = this.earliest(request.requestedAt);

		if (request.since && Date.parse(request.since) >= Date.parse(earliest)) return undefined;

		const reason = await this.decide(connector, parent.community);

		return reason ? earliest : undefined;
	}

	private earliest(requestedAt: string): string {
		const days = this.core.options.historyCap?.days ?? DEFAULT_CAP_DAYS;

		return new Date(Date.parse(requestedAt) - days * DAY_MS).toISOString();
	}

	private requests(community: string): Portal[] {
		return [...this.core.byChannel.values()]
			.flat()
			.filter((portal) => portal.community === community && portal.backfill && !portal.remoteThread)
			.sort((a, b) => a.key.localeCompare(b.key));
	}

	private decide(connector: HistoryConnector, community: string): Promise<CapReason | undefined> {
		const portals = this.requests(community);

		const signature = portals
			.map((portal) => `${portal.key} ${portal.backfill?.requestedAt}`)
			.join("\n");

		const known = this.decisions.get(community);

		if (known && known.signature === signature) return known.reason;

		const reason = this.evaluate(connector, community, portals).then(async (found) => {
			return found ?? (known ? await known.reason : undefined);
		});

		reason.catch(() => this.decisions.delete(community));
		this.decisions.set(community, { signature, reason });

		return reason;
	}

	private async evaluate(
		connector: HistoryConnector,
		community: string,
		portals: Portal[],
	): Promise<CapReason | undefined> {
		const core = this.core;
		const cap = core.options.historyCap;
		const first = portals[0];

		if (!first) return undefined;

		const members = await core.retrying(
			async () => (await connector.remoteMemberCount?.(first.remoteSpace)) ?? 0,
		);

		if (members > (cap?.members ?? DEFAULT_CAP_MEMBERS)) {
			return this.capped(community, "members", { members });
		}

		if (!connector.countHistory) return undefined;

		const limit = cap?.messages ?? DEFAULT_CAP_MESSAGES;

		for (const portal of portals) {
			const request = portal.backfill;

			if (!request) continue;

			const count = await core.retrying(
				async () =>
					(await connector.countHistory?.({
						...core.location(portal),
						...(request.since ? { since: request.since } : {}),
						until: request.requestedAt,
						limit,
					})) ?? 0,
			);

			if (count > limit) {
				return this.capped(community, "messages", {
					channel: portal.channel,
				});
			}
		}

		return undefined;
	}

	private capped(community: string, reason: CapReason, detail: Record<string, unknown>): CapReason {
		this.core.metrics.count("backfillsCapped", { reason });
		this.core.log.info({ community, reason, ...detail }, "bridge.backfill.capped");

		return reason;
	}
}
