import { canonicalSpaceRefs } from "../store.js";
import type { BridgeCore } from "./core.js";
import { registrationKey, remoteLocationKey } from "./keys.js";
import type { Portal } from "./types.js";

type LinkedPortals = {
	byChannel: Map<string, Portal[]>;
	byRemote: Map<string, Portal[]>;
};

export const linkedPortals = (core: BridgeCore, relaying: boolean): LinkedPortals => {
	const byChannel = new Map<string, Portal[]>();
	const byRemote = new Map<string, Portal[]>();

	for (const registration of core.registrations) {
		if (!registration.enabled || !relaying) continue;

		for (const link of registration.links) {
			const channel = canonicalSpaceRefs(link.channel);

			const portal: Portal = {
				key: `${registrationKey(registration.community, registration.id)} ${channel}`,
				community: registration.community,
				registration: registration.id,
				channel,
				parentChannel: channel,
				remoteRoom: link.remoteRoom,
				remoteName: link.remoteName,
				remoteSpace: registration.remoteSpace,
				platform: core.platform,
				mirrorModeration: registration.mirrorModeration ?? false,
				links: registration.links,
				...(link.backfill
					? {
							backfill: {
								...(link.backfill.since ? { since: link.backfill.since } : {}),
								requestedAt: link.backfill.requestedAt,
							},
						}
					: {}),
			};

			byChannel.set(channel, [...(byChannel.get(channel) ?? []), portal]);

			const remote = remoteLocationKey(registration.remoteSpace, link.remoteRoom);

			byRemote.set(remote, [...(byRemote.get(remote) ?? []), portal]);
		}
	}

	return { byChannel, byRemote };
};

export const threadPortals = async (
	core: BridgeCore,
	byChannel: Map<string, Portal[]>,
	relaying: boolean,
): Promise<Map<string, Portal[]>> => {
	const threads = new Map<string, Portal[]>();

	for (const registration of core.registrations) {
		if (!registration.enabled || !relaying) continue;

		const mappings = await core.store.list({
			registration: registrationKey(registration.community, registration.id),
			kind: "thread",
		});

		for (const mapping of mappings) {
			const parent = byChannel
				.get(mapping.channel)
				?.find((portal) => portal.registration === registration.id);

			if (!parent) continue;

			threads.set(mapping.rkey, [
				...(threads.get(mapping.rkey) ?? []),
				core.threadPortal(parent, mapping.rkey, mapping.remoteId),
			]);
		}
	}

	return threads;
};
