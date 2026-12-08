import type { Schema } from "@colibri-social/appview-db";
import type { Admit } from "@colibri-social/projections";
import { decideSpaceAccess } from "./access.js";
import { CommunityLoader } from "./loader.js";

export const admitCommunityWrites = (tables: Schema): Admit => {
	return async (db, ref, needs) => {
		const community = ref.space.community;

		if (!community) return { reason: "the space does not belong to a community", final: false };

		const loader = new CommunityLoader({ db, tables });
		const authz = await loader.authz(community, ref.author);
		const { channel, thread } = await loader.spaceStates(ref.space.uri, ref.space.spaceType);

		const decision = decideSpaceAccess({
			spaceType: ref.space.spaceType,
			authz,
			visibility: { profileIsPublic: false },
			channel,
			thread,
			access: "write",
			collection: ref.collection,
			attaching: needs.includes("attach"),
		});

		if (decision.authorized) return null;

		return { reason: decision.reason, final: decision.final };
	};
};
