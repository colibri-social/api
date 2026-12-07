import type { BridgedAttribution } from "@colibri-social/appview-db";
import { BridgeAvatars } from "./avatars.js";
import { BridgeBackfills } from "./backfills.js";
import { BridgesCore } from "./core.js";
import { BridgeMessages } from "./messages.js";
import { BridgeRegistrations } from "./registrations.js";
import { BridgeRooms } from "./rooms.js";
import type { BridgeRegistration, BridgesDeps, RemoteAuthor } from "./types.js";

export class Bridges {
	private readonly core: BridgesCore;
	private readonly registrations: BridgeRegistrations;
	private readonly avatars: BridgeAvatars;
	private readonly messages: BridgeMessages;
	private readonly rooms: BridgeRooms;
	private readonly backfillReports: BridgeBackfills;

	constructor(deps: BridgesDeps) {
		this.core = new BridgesCore(deps);
		this.registrations = new BridgeRegistrations(this.core);
		this.avatars = new BridgeAvatars(this.core);
		this.messages = new BridgeMessages(this.core);
		this.rooms = new BridgeRooms(this.core);
		this.backfillReports = new BridgeBackfills(this.core);
	}

	createPairing(
		...args: Parameters<BridgeRegistrations["createPairing"]>
	): ReturnType<BridgeRegistrations["createPairing"]> {
		return this.registrations.createPairing(...args);
	}

	pairing(
		...args: Parameters<BridgeRegistrations["pairing"]>
	): ReturnType<BridgeRegistrations["pairing"]> {
		return this.registrations.pairing(...args);
	}

	redeemPairing(
		...args: Parameters<BridgeRegistrations["redeemPairing"]>
	): ReturnType<BridgeRegistrations["redeemPairing"]> {
		return this.registrations.redeemPairing(...args);
	}

	install(
		...args: Parameters<BridgeRegistrations["install"]>
	): ReturnType<BridgeRegistrations["install"]> {
		return this.registrations.install(...args);
	}

	listRegistrations(
		...args: Parameters<BridgeRegistrations["listRegistrations"]>
	): ReturnType<BridgeRegistrations["listRegistrations"]> {
		return this.registrations.listRegistrations(...args);
	}

	registrationsHeldBy(
		...args: Parameters<BridgeRegistrations["registrationsHeldBy"]>
	): ReturnType<BridgeRegistrations["registrationsHeldBy"]> {
		return this.registrations.registrationsHeldBy(...args);
	}

	update(
		...args: Parameters<BridgeRegistrations["update"]>
	): ReturnType<BridgeRegistrations["update"]> {
		return this.registrations.update(...args);
	}

	revoke(
		...args: Parameters<BridgeRegistrations["revoke"]>
	): ReturnType<BridgeRegistrations["revoke"]> {
		return this.registrations.revoke(...args);
	}

	leave(
		...args: Parameters<BridgeRegistrations["leave"]>
	): ReturnType<BridgeRegistrations["leave"]> {
		return this.registrations.leave(...args);
	}

	replaceAvatar(
		...args: Parameters<BridgeAvatars["replaceAvatar"]>
	): ReturnType<BridgeAvatars["replaceAvatar"]> {
		return this.avatars.replaceAvatar(...args);
	}

	uploadBlob(
		...args: Parameters<BridgeAvatars["uploadBlob"]>
	): ReturnType<BridgeAvatars["uploadBlob"]> {
		return this.avatars.uploadBlob(...args);
	}

	postMessage(
		...args: Parameters<BridgeMessages["postMessage"]>
	): ReturnType<BridgeMessages["postMessage"]> {
		return this.messages.postMessage(...args);
	}

	importMessages(
		...args: Parameters<BridgeMessages["importMessages"]>
	): ReturnType<BridgeMessages["importMessages"]> {
		return this.messages.importMessages(...args);
	}

	editMessage(
		...args: Parameters<BridgeMessages["editMessage"]>
	): ReturnType<BridgeMessages["editMessage"]> {
		return this.messages.editMessage(...args);
	}

	deleteMessage(
		...args: Parameters<BridgeMessages["deleteMessage"]>
	): ReturnType<BridgeMessages["deleteMessage"]> {
		return this.messages.deleteMessage(...args);
	}

	addReaction(
		...args: Parameters<BridgeMessages["addReaction"]>
	): ReturnType<BridgeMessages["addReaction"]> {
		return this.messages.addReaction(...args);
	}

	removeReaction(
		...args: Parameters<BridgeMessages["removeReaction"]>
	): ReturnType<BridgeMessages["removeReaction"]> {
		return this.messages.removeReaction(...args);
	}

	listChannels(
		...args: Parameters<BridgeRooms["listChannels"]>
	): ReturnType<BridgeRooms["listChannels"]> {
		return this.rooms.listChannels(...args);
	}

	member(...args: Parameters<BridgeRooms["member"]>): ReturnType<BridgeRooms["member"]> {
		return this.rooms.member(...args);
	}

	remoteRooms(
		...args: Parameters<BridgeRooms["remoteRooms"]>
	): ReturnType<BridgeRooms["remoteRooms"]> {
		return this.rooms.remoteRooms(...args);
	}

	putRemoteRooms(
		...args: Parameters<BridgeRooms["putRemoteRooms"]>
	): ReturnType<BridgeRooms["putRemoteRooms"]> {
		return this.rooms.putRemoteRooms(...args);
	}

	mayRead(...args: Parameters<BridgeRooms["mayRead"]>): ReturnType<BridgeRooms["mayRead"]> {
		return this.rooms.mayRead(...args);
	}

	threadOpener(
		...args: Parameters<BridgeRooms["threadOpener"]>
	): ReturnType<BridgeRooms["threadOpener"]> {
		return this.rooms.threadOpener(...args);
	}

	ownThread(...args: Parameters<BridgeRooms["ownThread"]>): ReturnType<BridgeRooms["ownThread"]> {
		return this.rooms.ownThread(...args);
	}

	hideable(...args: Parameters<BridgeRooms["hideable"]>): ReturnType<BridgeRooms["hideable"]> {
		return this.rooms.hideable(...args);
	}

	reportBackfill(
		...args: Parameters<BridgeBackfills["reportBackfill"]>
	): ReturnType<BridgeBackfills["reportBackfill"]> {
		return this.backfillReports.reportBackfill(...args);
	}

	backfills(
		...args: Parameters<BridgeBackfills["backfills"]>
	): ReturnType<BridgeBackfills["backfills"]> {
		return this.backfillReports.backfills(...args);
	}

	linkedChannelOf(registration: BridgeRegistration, space: string): Promise<string | null> {
		return this.core.linkedChannelOf(registration, space);
	}

	registration(
		...args: Parameters<BridgesCore["registration"]>
	): ReturnType<BridgesCore["registration"]> {
		return this.core.registration(...args);
	}

	serialize<T>(community: string, task: () => Promise<T>): Promise<T> {
		return this.core.queues.run(community, task);
	}

	attributionFor(
		registration: BridgeRegistration,
		author: RemoteAuthor,
		remoteId?: string,
	): BridgedAttribution {
		return this.core.attribution(registration, author, remoteId);
	}
}
