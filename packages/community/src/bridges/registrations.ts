import { randomBytes } from "node:crypto";
import type { BridgeLink } from "@colibri-social/appview-db";
import { COLLECTIONS, communitySpaces } from "@colibri-social/lexicons";
import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import type { BridgesCore } from "./core.js";
import { requireChannels } from "./records.js";
import {
	BridgeError,
	type BridgePairing,
	type BridgeRegistration,
	type RegistrationKey,
	type RemoteSpace,
} from "./types.js";

const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PAIRING_CODE_LENGTH = 8;
const DEFAULT_PAIRING_TTL_SECONDS = 600;
const DEFAULT_MAX_PENDING_PAIRINGS = 10;

export const generatePairingCode = (): string => {
	const bytes = randomBytes(PAIRING_CODE_LENGTH);
	let code = "";

	for (const byte of bytes) code += PAIRING_ALPHABET[byte % PAIRING_ALPHABET.length];

	return code;
};

export const normalisePairingCode = (code: string): string => {
	return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
};

export class BridgeRegistrations {
	constructor(private readonly core: BridgesCore) {}

	async createPairing(
		bridge: string,
		remote: RemoteSpace,
	): Promise<{ code: string; expiresAt: string }> {
		this.core.throttle(`pairing ${bridge}`);

		const { db, tables } = this.core.deps;
		const now = this.core.now();

		const pending = await db
			.select({ code: tables.bridgePairings.code })
			.from(tables.bridgePairings)
			.where(
				and(
					eq(tables.bridgePairings.bridge, bridge),
					isNull(tables.bridgePairings.redeemedAt),
					gt(tables.bridgePairings.expiresAt, now.toISOString()),
				),
			);

		if (pending.length >= (this.core.deps.maxPendingPairings ?? DEFAULT_MAX_PENDING_PAIRINGS)) {
			throw new BridgeError("rateLimited", "the bridge has too many pairing codes waiting");
		}

		const ttl = this.core.deps.pairingTtlSeconds ?? DEFAULT_PAIRING_TTL_SECONDS;
		const expiresAt = new Date(now.getTime() + ttl * 1000).toISOString();
		const code = generatePairingCode();

		await db.insert(tables.bridgePairings).values({
			code,
			bridge,
			platform: remote.platform,
			remoteSpace: remote.remoteSpace,
			remoteSpaceName: remote.remoteSpaceName,
			createdAt: now.toISOString(),
			expiresAt,
		});

		return { code, expiresAt };
	}

	async pairing(code: string): Promise<BridgePairing> {
		const { db, tables } = this.core.deps;

		const [row] = await db
			.select()
			.from(tables.bridgePairings)
			.where(
				and(
					eq(tables.bridgePairings.code, normalisePairingCode(code)),
					isNull(tables.bridgePairings.redeemedAt),
					gt(tables.bridgePairings.expiresAt, this.core.now().toISOString()),
				),
			)
			.limit(1);

		if (!row) {
			throw new BridgeError("pairingNotFound", "that pairing code does not exist or has expired");
		}

		return row;
	}

	async redeemPairing(community: string, admin: string, code: string): Promise<BridgeRegistration> {
		await this.core.requireCommunity(community);

		const pairing = await this.pairing(code);
		const { db, tables } = this.core.deps;

		await this.requireUnregistered(community, pairing.bridge, pairing.remoteSpace);

		const claimed = await db
			.update(tables.bridgePairings)
			.set({ redeemedAt: this.core.now().toISOString() })
			.where(
				and(eq(tables.bridgePairings.code, pairing.code), isNull(tables.bridgePairings.redeemedAt)),
			)
			.returning({ code: tables.bridgePairings.code });

		if (claimed.length === 0) {
			throw new BridgeError("pairingNotFound", "that pairing code was already used");
		}

		const { rkey } = await this.core.deps.writer.put(community, {
			space: communitySpaces(community).configuration,
			collection: COLLECTIONS.bridgeRegistration,
			record: {
				$type: COLLECTIONS.bridgeRegistration,
				bridge: pairing.bridge,
				platform: pairing.platform,
				remoteSpace: pairing.remoteSpace,
				remoteSpaceName: pairing.remoteSpaceName,
				links: [],
				enabled: true,
				createdBy: admin,
				createdAt: this.core.now().toISOString(),
			},
		});

		return this.core.registration({ community, registration: rkey });
	}

	async install(
		community: string,
		admin: string,
		bridge: string,
		bridgeName: string,
	): Promise<BridgeRegistration> {
		await this.core.requireCommunity(community);
		await this.requireUnregistered(community, bridge, community);

		const { rkey } = await this.core.deps.writer.put(community, {
			space: communitySpaces(community).configuration,
			collection: COLLECTIONS.bridgeRegistration,
			record: {
				$type: COLLECTIONS.bridgeRegistration,
				bridge,
				platform: "external",
				remoteSpace: community,
				remoteSpaceName: bridgeName,
				links: [],
				channels: [],
				enabled: true,
				createdBy: admin,
				createdAt: this.core.now().toISOString(),
			},
		});

		return this.core.registration({ community, registration: rkey });
	}

	async listRegistrations(community: string): Promise<BridgeRegistration[]> {
		await this.core.requireCommunity(community);

		const { db, tables } = this.core.deps;

		return db
			.select()
			.from(tables.bridgeRegistrations)
			.where(eq(tables.bridgeRegistrations.community, community))
			.orderBy(desc(tables.bridgeRegistrations.id));
	}

	async registrationsHeldBy(bridge: string): Promise<BridgeRegistration[]> {
		const { db, tables } = this.core.deps;

		return db
			.select()
			.from(tables.bridgeRegistrations)
			.where(eq(tables.bridgeRegistrations.bridge, bridge))
			.orderBy(asc(tables.bridgeRegistrations.community), asc(tables.bridgeRegistrations.id));
	}

	async update(
		key: RegistrationKey,
		changes: {
			links?: BridgeLink[];
			channels?: string[];
			enabled?: boolean;
			mirrorModeration?: boolean;
		},
	): Promise<BridgeRegistration> {
		await this.core.requireCommunity(key.community);

		const current = await this.core.registration(key);
		const known = await this.core.knownChannels(key.community);

		const saved = new Set([...current.links.map((link) => link.channel), ...current.channels]);

		const kept = (channel: string) => {
			return known.has(channel) || !saved.has(channel);
		};

		const links = (changes.links ?? current.links).filter((link) => kept(link.channel));
		const channels = (changes.channels ?? current.channels).filter(kept);

		requireChannels(known, [...links.map((link) => link.channel), ...channels]);

		const record = await this.core.currentRegistrationRecord(key);

		await this.core.deps.writer.put(key.community, {
			space: communitySpaces(key.community).configuration,
			collection: COLLECTIONS.bridgeRegistration,
			rkey: key.registration,
			record: {
				...record,
				$type: COLLECTIONS.bridgeRegistration,
				links: links.map((link) => ({ ...link })),
				channels: [...new Set(channels)],
				enabled: changes.enabled ?? current.enabled,
				mirrorModeration: changes.mirrorModeration ?? current.mirrorModeration,
				updatedAt: this.core.now().toISOString(),
			},
		});

		return this.core.registration(key);
	}

	async revoke(key: RegistrationKey): Promise<void> {
		await this.core.requireCommunity(key.community);
		await this.core.registration(key);

		await this.core.deps.writer.remove(key.community, {
			space: communitySpaces(key.community).configuration,
			collection: COLLECTIONS.bridgeRegistration,
			rkey: key.registration,
		});
	}

	async leave(bridge: string, key: RegistrationKey): Promise<BridgeRegistration> {
		const registration = await this.core.held(bridge, key, "import");

		await this.revoke(key);

		return registration;
	}

	private async requireUnregistered(
		community: string,
		bridge: string,
		remoteSpace: string,
	): Promise<void> {
		const { db, tables } = this.core.deps;

		const [existing] = await db
			.select({ id: tables.bridgeRegistrations.id })
			.from(tables.bridgeRegistrations)
			.where(
				and(
					eq(tables.bridgeRegistrations.community, community),
					eq(tables.bridgeRegistrations.bridge, bridge),
					eq(tables.bridgeRegistrations.remoteSpace, remoteSpace),
				),
			)
			.limit(1);

		if (existing) {
			throw new BridgeError(
				"alreadyRegistered",
				"this bridge is already connected to the same remote space in this community",
			);
		}
	}
}
