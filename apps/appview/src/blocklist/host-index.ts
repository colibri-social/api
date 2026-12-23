export type HostIndex = {
	readonly size: number;
	mightContain(host: string): boolean;
	confirm(host: string): Promise<boolean>;
};

export const setHostIndex = (hosts: Iterable<string>): HostIndex => {
	const known = new Set(hosts);

	return {
		size: known.size,
		mightContain: (host) => known.has(host),
		confirm: async (host) => known.has(host),
	};
};

export const hostKey = (url: string): string | null => {
	const parsed = URL.parse(url);

	if (!parsed || !["http:", "https:"].includes(parsed.protocol)) return null;

	const hostname = parsed.hostname.replace(/\.$/, "");

	return parsed.port ? `${hostname}:${parsed.port}` : hostname;
};
