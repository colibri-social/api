type StreamStat = {
	type: string;
	bitrate: number;
	fractionLost: number;
};

type MediaStream = {
	paused: boolean;
	getStats: () => Promise<StreamStat[]>;
};

export type StreamStatType = "inbound-rtp" | "outbound-rtp";

const FRACTION_LOST_SCALE = 256;

export const packetLossOf = async (
	streams: Iterable<MediaStream>,
	type: StreamStatType,
): Promise<number> => {
	const active = [...streams].filter((stream) => !stream.paused);

	const samples = await Promise.all(
		active.map(async (stream) => stream.getStats().catch(() => [])),
	);

	const stats = samples.flat().filter((stat) => stat.type === type);
	const bitrate = stats.reduce((total, stat) => total + stat.bitrate, 0);

	if (bitrate === 0) return 0;

	const lost = stats.reduce((total, stat) => total + stat.fractionLost * stat.bitrate, 0);

	return lost / bitrate / FRACTION_LOST_SCALE;
};
