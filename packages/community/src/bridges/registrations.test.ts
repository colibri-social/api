import { channelSpace, SPACE_TYPES } from "@colibri-social/lexicons";
import { describe, expect, it } from "vitest";
import {
	ADMIN,
	BRIDGE,
	COMMUNITY,
	deleteChannel,
	expectFailure,
	GENERAL,
	installed,
	keyOf,
	linked,
	OTHER_BRIDGE,
	paired,
	RANDOM,
	REMOTE,
	t,
	useBridgesHarness,
	VOICE,
} from "./test-helpers.js";

useBridgesHarness();

describe("pairing", () => {
	it("registers a bridge with no links when an admin redeems its code", async () => {
		const registration = await paired();

		expect(registration).toMatchObject({
			community: COMMUNITY,
			bridge: BRIDGE,
			platform: "chat",
			remoteSpace: "server-1",
			remoteSpaceName: "Server One",
			links: [],
			enabled: true,
			createdBy: ADMIN,
		});

		expect(await t.bridges.registrationsHeldBy(BRIDGE)).toHaveLength(1);
	});

	it("accepts a code typed in lower case with separators", async () => {
		const { code } = await t.bridges.createPairing(BRIDGE, REMOTE);
		const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4).toLowerCase()}`;

		await expect(t.bridges.redeemPairing(COMMUNITY, ADMIN, typed)).resolves.toMatchObject({
			bridge: BRIDGE,
		});
	});

	it("refuses a code that was already used", async () => {
		const { code } = await t.bridges.createPairing(BRIDGE, REMOTE);

		await t.bridges.redeemPairing(COMMUNITY, ADMIN, code);

		await expectFailure(t.bridges.redeemPairing(COMMUNITY, ADMIN, code), "pairingNotFound");
	});

	it("refuses an expired code", async () => {
		const { code } = await t.bridges.createPairing(BRIDGE, REMOTE);

		t.clock = new Date(t.clock.getTime() + 11 * 60 * 1000);

		await expectFailure(t.bridges.pairing(code), "pairingNotFound");
	});

	it("refuses to connect the same remote space twice", async () => {
		await paired();

		const { code } = await t.bridges.createPairing(BRIDGE, REMOTE);

		await expectFailure(t.bridges.redeemPairing(COMMUNITY, ADMIN, code), "alreadyRegistered");
	});

	it("caps how many codes a bridge can hold open", async () => {
		for (let i = 0; i < 10; i++) await t.bridges.createPairing(BRIDGE, REMOTE);

		await expectFailure(t.bridges.createPairing(BRIDGE, REMOTE), "rateLimited");
	});
});

describe("links", () => {
	it("links a community voice channel to a remote room", async () => {
		const registration = await paired();
		const links = [{ channel: VOICE, remoteRoom: "room-3", remoteName: "voice" }];

		const updated = await t.bridges.update(keyOf(registration), { links });

		expect(updated.links).toEqual(links);
	});

	it("refuses a link to a channel the community does not have", async () => {
		const registration = await paired();
		const missing = channelSpace(COMMUNITY, SPACE_TYPES.channelText, "3lkmissing001");

		await expectFailure(
			t.bridges.update(keyOf(registration), {
				links: [{ channel: missing, remoteRoom: "room-9", remoteName: "gone" }],
			}),
			"channelNotFound",
		);
	});

	it("drops a link to a deleted channel when an admin saves other changes", async () => {
		const registration = await paired();
		const stale = { channel: RANDOM, remoteRoom: "room-2", remoteName: "random" };
		const fresh = { channel: GENERAL, remoteRoom: "room-1", remoteName: "general" };

		await t.bridges.update(keyOf(registration), { links: [stale], channels: [RANDOM] });
		await deleteChannel(RANDOM);

		const updated = await t.bridges.update(keyOf(registration), {
			links: [stale, fresh],
			channels: [RANDOM],
		});

		expect(updated.links).toEqual([fresh]);
		expect(updated.channels).toEqual([]);
	});

	it("drops links to deleted channels when an admin pauses the registration", async () => {
		const registration = await paired();
		const stale = { channel: RANDOM, remoteRoom: "room-2", remoteName: "random" };

		await t.bridges.update(keyOf(registration), { links: [stale] });
		await deleteChannel(RANDOM);

		const updated = await t.bridges.update(keyOf(registration), { enabled: false });

		expect(updated.links).toEqual([]);
		expect(updated.enabled).toBe(false);
	});

	it("replaces the remote room list a bridge reports", async () => {
		const registration = await paired();

		await t.bridges.putRemoteRooms(BRIDGE, keyOf(registration), [
			{ id: "room-1", name: "general" },
			{ id: "room-2", name: "random", kind: "text", parent: "Chat" },
		]);

		await t.bridges.putRemoteRooms(BRIDGE, keyOf(registration), [{ id: "room-2", name: "random" }]);

		const rooms = await t.bridges.remoteRooms(keyOf(registration));

		expect(rooms.map((room) => room.remoteRoom)).toEqual(["room-2"]);
	});

	it("updates a remote room the bridge reports again", async () => {
		const registration = await paired();

		await t.bridges.putRemoteRooms(BRIDGE, keyOf(registration), [
			{ id: "room-1", name: "general" },
			{ id: "room-2", name: "random" },
		]);

		await t.bridges.putRemoteRooms(BRIDGE, keyOf(registration), [
			{ id: "room-2", name: "off-topic", kind: "text" },
			{ id: "room-1", name: "general" },
		]);

		const rooms = await t.bridges.remoteRooms(keyOf(registration));

		expect(rooms).toMatchObject([
			{ remoteRoom: "room-2", name: "off-topic", kind: "text", position: 0 },
			{ remoteRoom: "room-1", name: "general", position: 1 },
		]);
	});

	it("keeps which remote rooms the bridge lacks permissions in", async () => {
		const registration = await paired();

		await t.bridges.putRemoteRooms(BRIDGE, keyOf(registration), [
			{ id: "room-1", name: "general", access: "noAccess" },
		]);

		await t.bridges.putRemoteRooms(BRIDGE, keyOf(registration), [
			{ id: "room-1", name: "general" },
			{ id: "room-2", name: "news", access: "noHistory" },
		]);

		expect(await t.bridges.remoteRooms(keyOf(registration))).toMatchObject([
			{ remoteRoom: "room-1", access: null },
			{ remoteRoom: "room-2", access: "noHistory" },
		]);
	});

	it("clears the remote rooms when a bridge reports none", async () => {
		const registration = await paired();

		await t.bridges.putRemoteRooms(BRIDGE, keyOf(registration), [
			{ id: "room-1", name: "general" },
		]);

		await t.bridges.putRemoteRooms(BRIDGE, keyOf(registration), []);

		expect(await t.bridges.remoteRooms(keyOf(registration))).toEqual([]);
	});
});

describe("installing", () => {
	it("registers a bridge by identity with no links or open channels", async () => {
		const registration = await installed();

		expect(registration).toMatchObject({
			community: COMMUNITY,
			bridge: BRIDGE,
			platform: "external",
			remoteSpace: COMMUNITY,
			remoteSpaceName: "bolt.example.com",
			links: [],
			channels: [],
			enabled: true,
			createdBy: ADMIN,
		});

		expect(await t.bridges.registrationsHeldBy(BRIDGE)).toHaveLength(1);
	});

	it("refuses to install the same bridge twice", async () => {
		await installed();

		await expectFailure(installed(), "alreadyRegistered");
	});

	it("installs next to a pairing of the same bridge", async () => {
		await paired();

		await expect(installed()).resolves.toMatchObject({ remoteSpace: COMMUNITY });
	});
});

describe("leaving", () => {
	it("lets a bridge revoke its own registration and nobody else's", async () => {
		const registration = await linked();

		await expectFailure(t.bridges.leave(OTHER_BRIDGE, keyOf(registration)), "forbidden");
		expect((await t.bridges.leave(BRIDGE, keyOf(registration))).id).toBe(registration.id);
		expect(await t.bridges.registrationsHeldBy(BRIDGE)).toEqual([]);
	});
});
