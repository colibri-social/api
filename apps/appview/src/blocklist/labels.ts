import type { IdentityResolver } from "@colibri-social/identity";
import { type SignedLabel, verifyLabelSignature } from "@colibri-social/space";
import { z } from "zod";
import type { Logger } from "../logger.js";
import { hostKey } from "./host-index.js";
import type { HostLabel } from "./store.js";

export const BLOCKED_PDS_LABEL = "blocked-pds";

const labelSchema = z.object({
	src: z.string(),
	uri: z.string(),
	cid: z.string().optional(),
	val: z.string(),
	neg: z.boolean().optional(),
	cts: z.string(),
	exp: z.string().optional(),
	ver: z.number().optional(),
	sig: z.instanceof(Uint8Array),
});

export type LabelReaderOptions = {
	labeler: string;
	identity: Pick<IdentityResolver, "labelKeyFor">;
	isProtected: (host: string) => boolean;
	log: Pick<Logger, "warn" | "error">;
};

export type LabelReader = {
	read: (values: readonly unknown[]) => Promise<HostLabel[]>;
};

export const createLabelReader = (options: LabelReaderOptions): LabelReader => {
	const { labeler, identity, isProtected, log } = options;
	const refreshedFor = new Set<string>();

	const isAuthentic = async (label: SignedLabel): Promise<boolean> => {
		const key = await identity.labelKeyFor(labeler);

		if (await verifyLabelSignature(label, key)) return true;
		if (refreshedFor.has(key)) return false;

		refreshedFor.add(key);

		const fresh = await identity.labelKeyFor(labeler, true);

		return fresh !== key && verifyLabelSignature(label, fresh);
	};

	const readOne = async (value: unknown): Promise<HostLabel | null> => {
		const parsed = labelSchema.safeParse(value);

		if (!parsed.success) return null;

		const label = parsed.data as SignedLabel;

		if (label.src !== labeler || label.val !== BLOCKED_PDS_LABEL) return null;

		const host = hostKey(label.uri);

		if (!host) {
			log.warn({ uri: label.uri }, "blocklist.subjectNotAHost");

			return null;
		}

		if (!(await isAuthentic(label))) {
			log.warn({ uri: label.uri }, "blocklist.signatureInvalid");

			return null;
		}

		if (isProtected(host) && !label.neg) {
			log.error({ host }, "blocklist.ownHostIgnored");

			return null;
		}

		return {
			host,
			blocked: !label.neg,
			labeledAt: label.cts,
			expiresAt: label.exp ?? null,
		};
	};

	return {
		read: async (values) => {
			const labels = new Map<string, HostLabel>();

			for (const value of values) {
				const label = await readOne(value);

				if (label) labels.set(label.host, label);
			}

			return [...labels.values()];
		},
	};
};
