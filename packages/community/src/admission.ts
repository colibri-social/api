import type { Queryable, Schema } from "@colibri-social/appview-db";
import type { Admit } from "@colibri-social/projections";
import { decideSpaceAccess } from "./access.js";
import { CommunityLoader } from "./loader.js";
import { loadWriteStates, type WriteStates } from "./write-states.js";

const ownerStates = async (
	db: Queryable,
	tables: Schema,
	community: string,
	space: { uri: string; spaceType: string },
): Promise<WriteStates> => {
	const loader = new CommunityLoader({ db, tables });
	const authz = await loader.authz(community, community);

	return { authz, ...(await loader.spaceStates(space.uri, space.spaceType)) };
};

export const admitCommunityWrites = (tables: Schema): Admit => {
	return async (db, ref, needs) => {
		const community = ref.space.community;

		if (!community) return { reason: "the space does not belong to a community", final: false };

		const { authz, channel, thread } =
			ref.author === community
				? await ownerStates(db, tables, community, ref.space)
				: await loadWriteStates(db, tables, {
						community,
						actor: ref.author,
						space: ref.space.uri,
						spaceType: ref.space.spaceType,
					});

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
