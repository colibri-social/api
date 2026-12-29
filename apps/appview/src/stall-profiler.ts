import { type Profiler, Session } from "node:inspector/promises";
import type { Logger } from "./logger.js";

const STALL_PROFILE_MS = 10_000;

const STALL_PROFILE_COOLDOWN_MS = 30 * 60 * 1000;

const SAMPLING_INTERVAL_US = 5_000;

const TOP_FUNCTIONS = 15;

const IDLE = "(idle)";

const SYNTHETIC = new Set(["(root)", "(program)", IDLE]);

type FunctionTime = {
	at: string;
	ms: number;
};

export type ProfileSummary = {
	profiledMs: number;
	busyMs: number;
	self: FunctionTime[];
	total: FunctionTime[];
};

export type StallProfilerOptions = {
	log: Pick<Logger, "warn">;
	capture?: (durationMs: number) => Promise<Profiler.Profile>;
	now?: () => number;
	durationMs?: number;
	cooldownMs?: number;
};

export type StallProfiler = {
	record: (lagMs: number) => Promise<void>;
};

const shortPath = (url: string): string => {
	return url.replace(/^.*\/node_modules\//, "").replace(/^file:\/\/(\/app\/)?/, "");
};

const labelOf = ({ functionName, url, lineNumber }: Profiler.ProfileNode["callFrame"]): string => {
	const name = functionName || "(anonymous)";

	return url ? `${name} ${shortPath(url)}:${lineNumber + 1}` : name;
};

const add = (times: Map<string, number>, at: string, us: number): void => {
	times.set(at, (times.get(at) ?? 0) + us);
};

const slowest = (times: ReadonlyMap<string, number>): FunctionTime[] => {
	return [...times]
		.filter(([at, us]) => us > 0 && !SYNTHETIC.has(at))
		.sort((a, b) => b[1] - a[1])
		.slice(0, TOP_FUNCTIONS)
		.map(([at, us]) => ({ at, ms: Math.round(us / 1000) }));
};

export const summarizeProfile = (profile: Profiler.Profile): ProfileSummary => {
	const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
	const selfOfNode = new Map<number, number>();
	const self = new Map<string, number>();
	const total = new Map<string, number>();
	const samples = profile.samples ?? [];
	const deltas = profile.timeDeltas ?? [];

	for (const [index, id] of samples.entries()) {
		const spent = Math.max(deltas[index + 1] ?? 0, 0);

		selfOfNode.set(id, (selfOfNode.get(id) ?? 0) + spent);
	}

	const stack = new Set<string>();

	const visit = (id: number): number => {
		const node = nodes.get(id);

		if (!node) return 0;

		const at = labelOf(node.callFrame);
		const own = selfOfNode.get(id) ?? 0;
		const outermost = !stack.has(at);
		let spent = own;

		stack.add(at);

		for (const child of node.children ?? []) spent += visit(child);

		add(self, at, own);

		if (outermost) {
			stack.delete(at);
			add(total, at, spent);
		}

		return spent;
	};

	const root = profile.nodes[0];
	const sampled = root ? visit(root.id) : 0;

	return {
		profiledMs: Math.round((profile.endTime - profile.startTime) / 1000),
		busyMs: Math.round((sampled - (self.get(IDLE) ?? 0)) / 1000),
		self: slowest(self),
		total: slowest(total),
	};
};

export const captureProfile = async (durationMs: number): Promise<Profiler.Profile> => {
	const session = new Session();

	session.connect();

	try {
		await session.post("Profiler.enable");
		await session.post("Profiler.setSamplingInterval", { interval: SAMPLING_INTERVAL_US });
		await session.post("Profiler.start");

		await new Promise<void>((resolve) => {
			setTimeout(resolve, durationMs).unref();
		});

		const { profile } = await session.post("Profiler.stop");

		return profile;
	} finally {
		session.disconnect();
	}
};

export const createStallProfiler = ({
	log,
	capture = captureProfile,
	now = Date.now,
	durationMs = STALL_PROFILE_MS,
	cooldownMs = STALL_PROFILE_COOLDOWN_MS,
}: StallProfilerOptions): StallProfiler => {
	let readyAt = 0;

	return {
		record: async (lagMs) => {
			if (now() < readyAt) return;

			readyAt = now() + durationMs + cooldownMs;

			try {
				const summary = summarizeProfile(await capture(durationMs));

				log.warn({ lagMs: Math.round(lagMs), ...summary }, "load.stallProfile");
			} catch (error) {
				log.warn({ err: error }, "load.stallProfileFailed");
			}
		},
	};
};
