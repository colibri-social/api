import type { Attributes } from "@opentelemetry/api";

export type Sample = {
	value: number;
	attributes?: Attributes;
};

export type GaugeName =
	| "buildInfo"
	| "connections"
	| "jetstreamLag"
	| "syncQueue"
	| "blockedHosts"
	| "drainState"
	| "writeMode"
	| "writeQueue"
	| "processMemory"
	| "voiceCalls"
	| "voiceParticipants"
	| "sfuWorkerCpu"
	| "sfuBitrate"
	| "sfuPacketLoss"
	| "sfuTransports"
	| "sfuVideoProducers"
	| "sfuVideoIngress"
	| "sfuVideoScore"
	| "sfuVideoConsumers"
	| "polyfillUsers"
	| "polyfillBlobs"
	| "polyfillBytes"
	| "users"
	| "pdsAccounts"
	| "busQueue"
	| "busListenerAge"
	| "eventLoopLag"
	| "dbPoolClients"
	| "bridgeRegistrations"
	| "bridgeRegistrationsWithoutRooms"
	| "bridgeBackfills"
	| "bridgeBackfillsStalled";

type GaugeSource = () => Sample[] | Promise<Sample[]>;

export type GaugeSamples = Partial<Record<GaugeName, Sample[]>>;

const sources = new Map<GaugeName, GaugeSource>();
let threadSamples: GaugeSamples = {};

export const observe = (name: GaugeName, source: GaugeSource): (() => void) => {
	sources.set(name, source);

	return () => {
		if (sources.get(name) === source) sources.delete(name);
	};
};

const readSource = async (name: GaugeName): Promise<Sample[]> => {
	try {
		return (await sources.get(name)?.()) ?? [];
	} catch {
		return [];
	}
};

export const readGauges = async (): Promise<GaugeSamples> => {
	const entries = await Promise.all(
		[...sources.keys()].map(async (name) => [name, await readSource(name)] as const),
	);

	return Object.fromEntries(entries);
};

export const setThreadGauges = (samples: GaugeSamples): void => {
	threadSamples = samples;
};

export const samplesOf = async (name: GaugeName): Promise<Sample[]> => {
	const fromThread = (threadSamples[name] ?? []).map(({ value, attributes }) => ({
		value,
		attributes: { ...attributes, thread: "sync" },
	}));

	return [...(await readSource(name)), ...fromThread];
};
