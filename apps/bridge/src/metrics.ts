import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
	BridgeCounterName,
	BridgeHealth,
	BridgeHistogramName,
	BridgeMetrics,
} from "@colibri-social/bridge-core";
import type { Attributes, Counter, Histogram, ObservableResult } from "@opentelemetry/api";
import { PrometheusExporter } from "@opentelemetry/exporter-prometheus";
import { MeterProvider } from "@opentelemetry/sdk-metrics";

export type BridgeMetricsHandle = {
	metrics: BridgeMetrics;
	watch: (health: () => BridgeHealth) => void;
	stop: () => Promise<void>;
};

const COUNTERS: Record<BridgeCounterName, { name: string; description: string }> = {
	relays: {
		name: "colibri_bridge_relays",
		description: "Relayed actions, by direction, action and outcome",
	},
	refreshFailures: {
		name: "colibri_bridge_refresh_failures",
		description: "Configuration loads that failed",
	},
	registrationsNotVisible: {
		name: "colibri_bridge_registrations_not_visible",
		description: "Announced registration changes the bridge never saw after retrying",
	},
	streamCloses: {
		name: "colibri_bridge_stream_closes",
		description: "Times the AppView event stream closed",
	},
	streamMoves: {
		name: "colibri_bridge_stream_moves",
		description: "Moves of the event stream to another AppView node, by reason",
	},
	attachmentsDropped: {
		name: "colibri_bridge_attachments_dropped",
		description: "Attachments left out of relayed messages, by reason",
	},
	platformRateLimits: {
		name: "colibri_bridge_platform_rate_limits",
		description: "Rate limits the remote platform applied, by global",
	},
	backfillMessages: {
		name: "colibri_bridge_backfill_messages",
		description: "Messages imported by history imports",
	},
	backfillFailures: {
		name: "colibri_bridge_backfill_failures",
		description: "History imports that stopped with an error, by code",
	},
	backfillsCapped: {
		name: "colibri_bridge_backfills_capped",
		description: "Spaces whose history imports were cut to recent days, by reason",
	},
	inboundReplayed: {
		name: "colibri_bridge_inbound_replayed",
		description: "Remote events delivered late, after a retry or a restart",
	},
	inboundExpired: {
		name: "colibri_bridge_inbound_expired",
		description: "Remote events dropped because the AppView was unavailable for too long",
	},
	caughtUp: {
		name: "colibri_bridge_caught_up",
		description: "Colibri changes relayed after a reconnect, by kind",
	},
};

const HISTOGRAMS: Record<
	BridgeHistogramName,
	{ name: string; description: string; boundaries: number[] }
> = {
	refreshDuration: {
		name: "colibri_bridge_refresh_duration_seconds",
		description: "Time to load the configuration and report rooms",
		boundaries: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120],
	},
};

const GAUGES = {
	up: { name: "colibri_bridge_up", description: "Always 1, labelled with the bridge version" },
	streamConnected: {
		name: "colibri_bridge_stream_connected",
		description: "1 while the AppView event stream is open",
	},
	platformConnected: {
		name: "colibri_bridge_platform_connected",
		description: "1 while the connection to the remote platform is ready",
	},
	platformPing: {
		name: "colibri_bridge_platform_ping_seconds",
		description: "Heartbeat round trip to the remote platform",
	},
	platformSpaces: {
		name: "colibri_bridge_platform_spaces",
		description: "Servers on the remote platform the bridge is in",
	},
	registrations: {
		name: "colibri_bridge_served_registrations",
		description: "Registrations this bridge serves, by state",
	},
	linkedChannels: {
		name: "colibri_bridge_linked_channels",
		description: "Colibri channels linked to a remote room",
	},
	backfills: {
		name: "colibri_bridge_backfill_jobs",
		description: "History imports in this process, by state",
	},
	pendingEvents: {
		name: "colibri_bridge_pending_events",
		description: "Remote events saved until the AppView takes them",
	},
} as const;

type GaugeName = keyof typeof GAUGES;

const samples = (
	health: BridgeHealth,
	version: string,
): Record<GaugeName, Array<{ value: number; attributes?: Attributes }>> => {
	const platform = health.platform;

	return {
		up: [{ value: 1, attributes: { version } }],
		streamConnected: [{ value: health.streamConnected ? 1 : 0 }],
		platformConnected: platform ? [{ value: platform.connected ? 1 : 0 }] : [],
		platformPing: platform?.pingMs !== undefined ? [{ value: platform.pingMs / 1000 }] : [],
		platformSpaces: platform?.spaces !== undefined ? [{ value: platform.spaces }] : [],
		registrations: [
			{ value: health.enabledRegistrations, attributes: { state: "enabled" } },
			{
				value: health.registrations - health.enabledRegistrations,
				attributes: { state: "paused" },
			},
		],
		linkedChannels: [{ value: health.linkedChannels }],
		backfills: [
			{ value: health.backfillsActive, attributes: { state: "active" } },
			{ value: health.backfillsWaiting, attributes: { state: "waiting" } },
		],
		pendingEvents: [{ value: health.pendingEvents }],
	};
};

export const bridgeVersion = (): string => {
	try {
		const path = fileURLToPath(new URL("../package.json", import.meta.url));
		const parsed = JSON.parse(readFileSync(path, "utf8")) as { version?: string };

		return process.env.VERSION || parsed.version || "0.0.0";
	} catch {
		return process.env.VERSION || "0.0.0";
	}
};

export const startBridgeMetrics = (options: {
	host: string;
	port: number;
	version: string;
	platform: string;
}): BridgeMetricsHandle => {
	const exporter = new PrometheusExporter({
		host: options.host,
		port: options.port,
		withoutScopeInfo: true,
		withoutTargetInfo: true,
	});

	const provider = new MeterProvider({ readers: [exporter] });
	const meter = provider.getMeter("colibri-bridge");
	const constants: Attributes = { platform: options.platform };
	let health: (() => BridgeHealth) | null = null;

	const counters = Object.fromEntries(
		Object.entries(COUNTERS).map(([key, spec]) => [
			key,
			meter.createCounter(spec.name, { description: spec.description }),
		]),
	) as Record<BridgeCounterName, Counter>;

	const histograms = Object.fromEntries(
		Object.entries(HISTOGRAMS).map(([key, spec]) => [
			key,
			meter.createHistogram(spec.name, {
				description: spec.description,
				advice: { explicitBucketBoundaries: spec.boundaries },
			}),
		]),
	) as Record<BridgeHistogramName, Histogram>;

	const observeAll = (name: GaugeName, result: ObservableResult) => {
		if (!health) return;

		for (const sample of samples(health(), options.version)[name]) {
			result.observe(sample.value, { ...constants, ...sample.attributes });
		}
	};

	for (const [name, spec] of Object.entries(GAUGES) as [
		GaugeName,
		{ name: string; description: string },
	][]) {
		meter
			.createObservableGauge(spec.name, { description: spec.description })
			.addCallback((result) => observeAll(name, result));
	}

	for (const global of ["true", "false"]) {
		counters.platformRateLimits.add(0, { ...constants, global });
	}

	for (const name of [
		"refreshFailures",
		"registrationsNotVisible",
		"streamCloses",
		"inboundReplayed",
		"inboundExpired",
	] as const) {
		counters[name].add(0, constants);
	}

	return {
		metrics: {
			count: (name, labels = {}, by = 1) => {
				counters[name].add(by, { ...constants, ...labels });
			},
			record: (name, value, labels = {}) => {
				histograms[name].record(value, { ...constants, ...labels });
			},
		},
		watch: (source) => {
			health = source;
		},
		stop: async () => {
			await provider.shutdown().catch(() => undefined);
		},
	};
};
