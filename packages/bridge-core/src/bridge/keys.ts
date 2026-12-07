export type ColibriRecordKey = { channel: string; did: string; rkey: string };

export const registrationKey = (community: string, registration: string): string => {
	return `${community} ${registration}`;
};

export const colibriRecordKey = (key: ColibriRecordKey): string => {
	return `${key.channel} ${key.did} ${key.rkey}`;
};

export const parseColibriRecordKey = (value: string): ColibriRecordKey | null => {
	const [channel, did, rkey] = value.split(" ");

	return channel && did && rkey ? { channel, did, rkey } : null;
};

export const remoteLocationKey = (remoteSpace: string, remoteRoom: string): string => {
	return `${remoteSpace} ${remoteRoom}`;
};
