import type { BridgedAttribution } from "@colibri-social/appview-db";
import { COLLECTIONS, communitySpaces, SPACE_TYPES, spaceTypeOf } from "@colibri-social/lexicons";
import { and, eq } from "drizzle-orm";
import { notLinked } from "./records.js";
import { SerialQueues } from "./serial-queues.js";
import { TokenBuckets } from "./token-buckets.js";
import {
	type BridgedRecordKey,
	BridgeError,
	type BridgeRegistration,
	type BridgesDeps,
	type RateLimit,
	type RegistrationKey,
	type RemoteAuthor,
} from "./types.js";

const DEFAULT_RATE_LIMIT: RateLimit = { capacity: 30, refillPerSecond: 5 };
const DEFAULT_IMPORT_RATE_LIMIT: RateLimit = { capacity: 250, refillPerSecond: 5 };
const DEFAULT_KEYED_IMPORT_RATE_LIMIT: RateLimit = { capacity: 1000, refillPerSecond: 25 };
const DEFAULT_BLOB_RATE_LIMIT: RateLimit = { capacity: 20, refillPerSecond: 0.5 };

export class BridgesCore {
	readonly buckets: TokenBuckets;
	readonly importBuckets: TokenBuckets;
	readonly keyedImportBuckets: TokenBuckets;
	readonly blobBuckets: TokenBuckets;
	readonly queues = new SerialQueues();

	constructor(readonly deps: BridgesDeps) {
		this.buckets = new TokenBuckets(deps.rateLimit ?? DEFAULT_RATE_LIMIT);
		this.importBuckets = new TokenBuckets(deps.importRateLimit ?? DEFAULT_IMPORT_RATE_LIMIT);

		this.keyedImportBuckets = new TokenBuckets(
			deps.keyedImportRateLimit ?? DEFAULT_KEYED_IMPORT_RATE_LIMIT,
		);

		this.blobBuckets = new TokenBuckets(deps.blobRateLimit ?? DEFAULT_BLOB_RATE_LIMIT);
	}

	now(): Date {
		return this.deps.now?.() ?? new Date();
	}

	async requireCommunity(community: string): Promise<void> {
		if (!(await this.deps.loader.community(community))) {
			throw new BridgeError("communityNotFound", "no community exists at that identifier");
		}
	}

	throttle(key: string): void {
		const wait = this.buckets.take(key, this.now().getTime());

		if (wait > 0) {
			throw new BridgeError("rateLimited", "the bridge is sending requests too quickly", wait);
		}
	}

	async registration(key: RegistrationKey): Promise<BridgeRegistration> {
		const { db, tables } = this.deps;

		const [row] = await db
			.select()
			.from(tables.bridgeRegistrations)
			.where(
				and(
					eq(tables.bridgeRegistrations.community, key.community),
					eq(tables.bridgeRegistrations.id, key.registration),
				),
			)
			.limit(1);

		if (!row) {
			throw new BridgeError(
				"registrationNotFound",
				"the community has no such bridge registration",
			);
		}

		return row;
	}

	async linkedChannelOf(registration: BridgeRegistration, space: string): Promise<string | null> {
		if (!registration.enabled) return null;

		const linked = (channel: string) => {
			return (
				registration.links.some((link) => link.channel === channel) ||
				registration.channels.includes(channel)
			);
		};

		if (linked(space)) return space;
		if (spaceTypeOf(space) !== SPACE_TYPES.channelThread) return null;

		const thread = await this.deps.loader.threadRow(space);

		if (!thread || thread.community !== registration.community) return null;
		if (thread.visibleToRoles.length > 0 || thread.visibleToMembers.length > 0) return null;

		return linked(thread.channel) ? thread.channel : null;
	}

	async messageExists(space: string, author: string, rkey: string): Promise<boolean> {
		const { db, tables } = this.deps;

		const [row] = await db
			.select({ rkey: tables.messages.rkey })
			.from(tables.messages)
			.where(
				and(
					eq(tables.messages.space, space),
					eq(tables.messages.author, author),
					eq(tables.messages.rkey, rkey),
				),
			)
			.limit(1);

		return row !== undefined;
	}

	attribution(
		registration: BridgeRegistration,
		author: RemoteAuthor,
		remoteMessage?: string,
	): BridgedAttribution {
		return {
			registration: registration.id,
			platform: registration.platform,
			remoteId: author.id,
			name: author.name,
			...(author.avatar ? { avatar: author.avatar } : {}),
			...(remoteMessage ? { remoteMessage } : {}),
		};
	}

	async held(
		bridge: string,
		key: RegistrationKey,
		budget: "live" | "import" = "live",
	): Promise<BridgeRegistration> {
		await this.requireCommunity(key.community);

		const registration = await this.registration(key);

		if (registration.bridge !== bridge) {
			throw new BridgeError(
				"forbidden",
				"the caller is not the bridge this registration belongs to",
			);
		}

		if (budget === "live") this.throttle(`registration ${key.community} ${key.registration}`);

		return registration;
	}

	async writable(bridge: string, key: RegistrationKey): Promise<BridgeRegistration> {
		const registration = await this.held(bridge, key);

		if (!registration.enabled) {
			throw new BridgeError("disabled", "an admin has paused this registration");
		}

		return registration;
	}

	async linked(bridge: string, key: RegistrationKey, channel: string): Promise<BridgeRegistration> {
		const registration = await this.writable(bridge, key);

		if (!(await this.linkedChannelOf(registration, channel))) throw notLinked();

		return registration;
	}

	async ownRecord(input: BridgedRecordKey, collection: string): Promise<Record<string, unknown>> {
		const current = await this.deps.writer.currentRecord(
			input.community,
			input.channel,
			collection,
			input.rkey,
		);

		if (!current) throw new BridgeError("recordNotFound", "no such record in that channel");

		const bridged = current.bridged as { registration?: unknown } | undefined;

		if (bridged?.registration !== input.registration) {
			throw new BridgeError("notBridged", "that record was not written for this registration");
		}

		return current;
	}

	async currentRegistrationRecord(key: RegistrationKey): Promise<Record<string, unknown>> {
		const record = await this.deps.writer.currentRecord(
			key.community,
			communitySpaces(key.community).configuration,
			COLLECTIONS.bridgeRegistration,
			key.registration,
		);

		if (!record) {
			throw new BridgeError(
				"registrationNotFound",
				"the community has no such bridge registration",
			);
		}

		return record;
	}

	async knownChannels(community: string): Promise<Set<string>> {
		const { db, tables } = this.deps;

		const rows = await db
			.select({ space: tables.channels.space })
			.from(tables.channels)
			.where(eq(tables.channels.community, community));

		return new Set(rows.map((row) => row.space));
	}
}
