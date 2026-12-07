import { COLLECTIONS, SELF, SPACE_TYPES, spaceTypeOf } from "@colibri-social/lexicons";
import { tryParseSpaceRef } from "@colibri-social/space";
import { and, asc, eq, notInArray } from "drizzle-orm";
import { effectivePermissions, has, isAdmin, isMember, isPrivateChannel } from "../authz.js";
import { toChannelState } from "../loader.js";
import type { BridgesCore } from "./core.js";
import { notLinked } from "./records.js";
import {
	type BridgeChannel,
	type BridgedHideInput,
	BridgeError,
	type BridgeMember,
	type BridgeRegistration,
	type BridgeRemoteRoom,
	type RegistrationKey,
	type RemoteRoomInput,
} from "./types.js";

export class BridgeRooms {
	constructor(private readonly core: BridgesCore) {}

	async listChannels(bridge: string, key: RegistrationKey): Promise<BridgeChannel[]> {
		const registration = await this.core.held(bridge, key);
		const { db, tables, loader } = this.core.deps;

		const [rows, scopes, roles, baseline] = await Promise.all([
			db
				.select()
				.from(tables.channels)
				.where(eq(tables.channels.community, key.community))
				.orderBy(asc(tables.channels.position)),
			loader.categoryScopes(key.community),
			loader.roles(key.community),
			loader.baseline(key.community),
		]);

		const defaultRole = roles.find((role) => role.isDefault);

		const newMember = {
			actor: "",
			community: key.community,
			isOwner: false,
			isBanned: false,
			roles: defaultRole ? [defaultRole] : [],
			baseline,
			member: {
				did: "",
				roles: defaultRole ? [defaultRole.rkey] : [],
				nickname: null,
				joinedAt: "",
			},
		};

		const channels: BridgeChannel[] = [];

		for (const row of rows) {
			if (row.spaceType !== SPACE_TYPES.channelText && row.spaceType !== SPACE_TYPES.channelVoice) {
				continue;
			}

			const category = row.category ? (scopes.get(row.category) ?? null) : null;

			const channel = toChannelState(row, category);

			if (channel.voice) {
				if (!has(newMember, "voice.chat", channel)) continue;
			} else if (isPrivateChannel(channel, defaultRole?.rkey)) continue;

			const open = (await this.core.linkedChannelOf(registration, row.space)) !== null;

			channels.push({ row, category, roles, open });
		}

		return channels;
	}

	async member(
		bridge: string,
		key: RegistrationKey,
		did: string,
		channel?: string,
	): Promise<BridgeMember> {
		const registration = await this.core.writable(bridge, key);
		const parent = channel ? await this.core.linkedChannelOf(registration, channel) : null;

		if (channel && !parent) throw notLinked();

		const { loader } = this.core.deps;

		const [authz, state] = await Promise.all([
			loader.authz(key.community, did),
			parent ? loader.channel(parent) : null,
		]);

		if (parent && !state) throw notLinked();

		const member = isMember(authz) && !authz.isBanned;
		const owner = !authz.isBanned && isAdmin(authz);

		if (!member) return { did, member, owner, roles: [], permissions: [] };

		const roles = [...authz.roles].sort((left, right) => right.position - left.position);

		return { did, member, owner, roles, permissions: effectivePermissions(authz, state) };
	}

	async remoteRooms(key: RegistrationKey): Promise<BridgeRemoteRoom[]> {
		await this.core.requireCommunity(key.community);
		await this.core.registration(key);

		const { db, tables } = this.core.deps;

		return db
			.select()
			.from(tables.bridgeRemoteRooms)
			.where(
				and(
					eq(tables.bridgeRemoteRooms.community, key.community),
					eq(tables.bridgeRemoteRooms.registration, key.registration),
				),
			)
			.orderBy(asc(tables.bridgeRemoteRooms.position));
	}

	async putRemoteRooms(
		bridge: string,
		key: RegistrationKey,
		rooms: RemoteRoomInput[],
	): Promise<void> {
		await this.core.held(bridge, key);

		const { db, tables } = this.core.deps;
		const updatedAt = this.core.now().toISOString();

		await db.transaction(async (tx) => {
			const seen = new Set<string>();

			for (const [position, room] of rooms.entries()) {
				if (seen.has(room.id)) continue;

				seen.add(room.id);

				const row = {
					community: key.community,
					registration: key.registration,
					remoteRoom: room.id,
					name: room.name,
					kind: room.kind ?? null,
					parent: room.parent ?? null,
					access: room.access ?? null,
					position,
					updatedAt,
				};

				await tx
					.insert(tables.bridgeRemoteRooms)
					.values(row)
					.onConflictDoUpdate({
						target: [
							tables.bridgeRemoteRooms.community,
							tables.bridgeRemoteRooms.registration,
							tables.bridgeRemoteRooms.remoteRoom,
						],
						set: row,
					});
			}

			const registrationRows = and(
				eq(tables.bridgeRemoteRooms.community, key.community),
				eq(tables.bridgeRemoteRooms.registration, key.registration),
			);

			await tx
				.delete(tables.bridgeRemoteRooms)
				.where(
					seen.size === 0
						? registrationRows
						: and(registrationRows, notInArray(tables.bridgeRemoteRooms.remoteRoom, [...seen])),
				);
		});
	}

	async mayRead(bridge: string, space: string): Promise<boolean> {
		const community = tryParseSpaceRef(space)?.authority;

		if (!community) return false;

		const { db, tables } = this.core.deps;

		const rows = await db
			.select()
			.from(tables.bridgeRegistrations)
			.where(
				and(
					eq(tables.bridgeRegistrations.bridge, bridge),
					eq(tables.bridgeRegistrations.community, community),
				),
			);

		for (const registration of rows) {
			if (await this.core.linkedChannelOf(registration, space)) return true;
		}

		return false;
	}

	async threadOpener(
		bridge: string,
		key: RegistrationKey,
		channel: string,
		anchor?: { did: string; rkey: string },
	): Promise<BridgeRegistration> {
		const registration = await this.core.writable(bridge, key);

		if ((await this.core.linkedChannelOf(registration, channel)) !== channel) {
			throw notLinked();
		}

		if (anchor && !(await this.core.messageExists(channel, anchor.did, anchor.rkey))) {
			throw new BridgeError("messageNotFound", "the anchor message is not in that channel");
		}

		return registration;
	}

	async ownThread(
		bridge: string,
		key: RegistrationKey,
		thread: string,
	): Promise<{ registration: BridgeRegistration; record: Record<string, unknown> }> {
		const registration = await this.core.writable(bridge, key);

		if (spaceTypeOf(thread) !== SPACE_TYPES.channelThread) {
			throw new BridgeError("threadNotFound", "no thread exists in that space");
		}

		const record = await this.core.deps.writer.currentRecord(
			key.community,
			thread,
			COLLECTIONS.thread,
			SELF,
		);

		if (!record) throw new BridgeError("threadNotFound", "no thread exists in that space");

		const bridged = record.bridged as { registration?: unknown } | undefined;

		if (bridged?.registration !== key.registration) {
			throw new BridgeError("notBridged", "that thread was not opened for this registration");
		}

		return { registration, record };
	}

	async hideable(bridge: string, input: BridgedHideInput): Promise<BridgeRegistration> {
		const registration = await this.core.linked(bridge, input, input.channel);

		if (!registration.mirrorModeration) {
			throw new BridgeError(
				"moderationMirrorOff",
				"moderation mirroring is turned off for this registration",
			);
		}

		if (input.subject.did === input.community) {
			throw new BridgeError(
				"notBridged",
				"that message was written by the community, delete it with deleteMessage instead",
			);
		}

		if (!(await this.core.messageExists(input.channel, input.subject.did, input.subject.rkey))) {
			throw new BridgeError("recordNotFound", "no such message in that channel");
		}

		return registration;
	}
}
