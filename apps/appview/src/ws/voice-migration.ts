import type { AppContext } from "../context.js";
import { probeUrlOf, signalingUrlOf, type VoiceCalls, type VoiceNode } from "../voice-calls.js";
import type { ServerFrame } from "./events.js";

export type MigrationCandidate = {
	nodeId: string;
	region: string;
	signalingUrl: string;
	probeUrl: string;
};

export type RttResult = {
	nodeId: string;
	rttMs?: number;
};

export type Migration = {
	candidates: MigrationCandidate[];
	deadline: Date;
	reports: Map<string, RttResult[]>;
	timer: ReturnType<typeof setTimeout> | null;
	target: MigrationCandidate | null;
};

export const candidateOf = (node: VoiceNode): MigrationCandidate => {
	return {
		nodeId: node.id,
		region: node.region,
		signalingUrl: signalingUrlOf(node),
		probeUrl: probeUrlOf(node),
	};
};

const worstRtt = (candidate: MigrationCandidate, reports: Iterable<RttResult[]>): number => {
	let worst = 0;

	for (const results of reports) {
		const rtt = results.find((result) => result.nodeId === candidate.nodeId)?.rttMs;

		worst = Math.max(worst, rtt ?? Number.POSITIVE_INFINITY);
	}

	return worst;
};

export const pickTarget = (
	candidates: readonly MigrationCandidate[],
	reports: ReadonlyMap<string, RttResult[]>,
): MigrationCandidate | null => {
	let best: MigrationCandidate | null = null;
	let bestRtt = Number.POSITIVE_INFINITY;

	for (const candidate of candidates) {
		const rtt = worstRtt(candidate, reports.values());

		if (best === null || rtt < bestRtt) {
			best = candidate;
			bestRtt = rtt;
		}
	}

	return best;
};

export type CallMover = {
	voiceCalls: Pick<VoiceCalls, "candidates" | "handOver" | "end">;
	broadcast: (channel: string, frame: ServerFrame) => void;
	log: AppContext["log"];
};

export const moveCall = async (
	mover: CallMover,
	channel: string,
	target: MigrationCandidate,
	now: boolean,
): Promise<void> => {
	const handedOver = await mover.voiceCalls.handOver(channel, target.nodeId);

	if (!handedOver) {
		mover.log.warn({ channel, target: target.nodeId }, "voice.handOverMissed");
	}

	mover.broadcast(channel, {
		$type: "social.colibri.beta.voice.defs#migrateTo",
		nodeId: target.nodeId,
		signalingUrl: target.signalingUrl,
		channel,
		...(now ? { now: true } : {}),
	});
};

export const releaseCalls = async (
	mover: CallMover,
	channels: readonly string[],
	migrations: ReadonlyMap<string, Migration>,
): Promise<ReadonlySet<string>> => {
	const moved = new Set(channels.filter((channel) => migrations.get(channel)?.target));
	const pending = channels.filter((channel) => !moved.has(channel));

	if (pending.length === 0) {
		return moved;
	}

	const candidates = (await mover.voiceCalls.candidates()).map(candidateOf);

	for (const channel of pending) {
		const reports = migrations.get(channel)?.reports ?? new Map<string, RttResult[]>();
		const target = pickTarget(candidates, reports);

		if (!target) {
			await mover.voiceCalls.end(channel);

			continue;
		}

		await moveCall(mover, channel, target, true);
		moved.add(channel);
	}

	mover.log.info(
		{ calls: pending.length, moved: moved.size, candidates: candidates.length },
		"voice.callsReleased",
	);

	return moved;
};
