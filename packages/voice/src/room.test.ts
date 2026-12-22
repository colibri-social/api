import type { WebRtcServer } from "mediasoup/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMAND_FALL_DELAY_MS } from "./demand.js";
import {
	asRouter,
	createFakeConsumer,
	createFakeRouter,
	createFakeTransport,
} from "./mock-mediasoup.js";
import {
	buildWebRtcTransportOptions,
	mediaCodecs,
	SCREEN_CONSUMER_PRIORITY,
	SCREEN_KEYFRAME_REQUEST_DELAY_MS,
	SEND_MAX_INCOMING_BITRATE,
	VoiceRoom,
} from "./room.js";

const webRtcTransportOptions = buildWebRtcTransportOptions({ listenIp: "0.0.0.0" });

async function createRoom(rawRouter = createFakeRouter()) {
	const room = await VoiceRoom.create(
		asRouter(rawRouter),
		"at://did:plc:community/social.colibri.beta.channel/vc",
		{
			webRtcTransportOptions,
		},
	);

	return { room, rawRouter };
}

describe("mediaCodecs", () => {
	it("asks opus for inband fec and dtx", () => {
		const opus = mediaCodecs().find((codec) => codec.mimeType === "audio/opus");

		expect(opus?.parameters).toMatchObject({ useinbandfec: 1, usedtx: 1 });
	});

	it("keeps VP8 as the default video codec and offers VP9, AV1 and H264 up to 1080p", () => {
		const video = mediaCodecs().filter((codec) => codec.kind === "video");

		expect(video.map((codec) => codec.mimeType)).toEqual([
			"video/VP8",
			"video/VP9",
			"video/H264",
			"video/H264",
			"video/AV1",
		]);

		expect(video[1]?.parameters).toEqual({ "profile-id": 0 });

		expect(video.slice(2, 4).map((codec) => codec.parameters?.["profile-level-id"])).toEqual([
			"42e028",
			"640c28",
		]);

		for (const codec of video) {
			expect(codec.rtcpFeedback).toContainEqual({ type: "nack", parameter: "pli" });
			expect(codec.rtcpFeedback).toContainEqual({ type: "transport-cc" });
		}
	});
});

describe("buildWebRtcTransportOptions", () => {
	it("declares both a udp and a tcp listen info", () => {
		const options = buildWebRtcTransportOptions({ listenIp: "0.0.0.0" });

		expect(options.listenInfos).toEqual([
			{ ip: "0.0.0.0", announcedAddress: undefined, protocol: "udp" },
			{ ip: "0.0.0.0", announcedAddress: undefined, protocol: "tcp" },
		]);
	});

	it("omits the initial outgoing bitrate when none is configured", () => {
		const options = buildWebRtcTransportOptions({ listenIp: "0.0.0.0" });

		expect(options.initialAvailableOutgoingBitrate).toBeUndefined();
	});

	it("carries a configured initial outgoing bitrate", () => {
		const options = buildWebRtcTransportOptions({
			listenIp: "0.0.0.0",
			initialAvailableOutgoingBitrate: 300_000,
		});

		expect(options.initialAvailableOutgoingBitrate).toBe(300_000);
	});

	it("carries the announced ip through to both protocols", () => {
		const options = buildWebRtcTransportOptions({
			listenIp: "0.0.0.0",
			announcedIp: "203.0.113.1",
		});

		expect(options.listenInfos).toEqual([
			{ ip: "0.0.0.0", announcedAddress: "203.0.113.1", protocol: "udp" },
			{ ip: "0.0.0.0", announcedAddress: "203.0.113.1", protocol: "tcp" },
		]);
	});

	it("routes transports through the worker's WebRtcServer when one is given", () => {
		const webRtcServer = { id: "server-1" } as unknown as WebRtcServer;

		const options = buildWebRtcTransportOptions({
			listenIp: "0.0.0.0",
			webRtcServer,
			initialAvailableOutgoingBitrate: 300_000,
		});

		expect(options).toEqual({
			webRtcServer,
			enableUdp: true,
			enableTcp: true,
			preferUdp: true,
			initialAvailableOutgoingBitrate: 300_000,
		});
	});
});

describe("VoiceRoom", () => {
	it("emits participant-joined the first time a did creates a transport", async () => {
		const { room } = await createRoom();
		const joined: string[] = [];

		room.on("participant-joined", ({ did }) => joined.push(did));

		await room.createTransport("did:plc:a", "send");
		await room.createTransport("did:plc:a", "recv");

		expect(joined).toEqual(["did:plc:a"]);
		expect(room.hasParticipant("did:plc:a")).toBe(true);
	});

	it("produces, tracks and reports producers in a snapshot", async () => {
		const { room } = await createRoom();
		const added: unknown[] = [];

		room.on("producer-added", (event) => added.push(event));

		const transport = await room.createTransport("did:plc:a", "send");

		const producer = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		expect(added).toEqual([
			{ did: "did:plc:a", producerId: producer.id, kind: "audio", source: "mic", paused: false },
		]);

		expect(room.snapshotProducers()).toEqual([
			{ did: "did:plc:a", producerId: producer.id, kind: "audio", source: "mic", paused: false },
		]);
	});

	it("registers mic producers with the audio level observer", async () => {
		const { room, rawRouter } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		const producer = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		expect(rawRouter.audioLevelObserver.addProducer).toHaveBeenCalledWith({
			producerId: producer.id,
		});
	});

	it("does not register a screen share audio producer with the audio level observer", async () => {
		const { room, rawRouter } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "screen",
		});

		expect(rawRouter.audioLevelObserver.addProducer).not.toHaveBeenCalled();
	});

	it("closes a producer and removes it from the snapshot", async () => {
		const { room } = await createRoom();
		const removed: unknown[] = [];

		room.on("producer-removed", (event) => removed.push(event));

		const transport = await room.createTransport("did:plc:a", "send");

		const producer = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		room.closeProducer("did:plc:a", producer.id);

		expect(removed).toEqual([{ did: "did:plc:a", producerId: producer.id, source: "mic" }]);
		expect(room.snapshotProducers()).toEqual([]);
	});

	it("reports camera and screen sharing from the participant's video producers", async () => {
		const { room } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		const produce = (kind: "audio" | "video", source: string) => {
			return room.produce("did:plc:a", transport.id, { kind, rtpParameters: {} as never, source });
		};

		await produce("audio", "mic");
		await produce("audio", "screen");
		expect(room.getSharing("did:plc:a")).toEqual({ camera: false, screen: false });

		const camera = await produce("video", "camera");

		await produce("video", "screen");
		expect(room.getSharing("did:plc:a")).toEqual({ camera: true, screen: true });

		room.closeProducer("did:plc:a", camera.id);
		expect(room.getSharing("did:plc:a")).toEqual({ camera: false, screen: true });
		expect(room.getSharing("did:plc:unknown")).toEqual({ camera: false, screen: false });
	});

	it("removes a participant and their producers on leave", async () => {
		const { room } = await createRoom();
		const left: unknown[] = [];

		room.on("participant-left", (event) => left.push(event));

		const transport = await room.createTransport("did:plc:a", "send");

		await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		await room.leave("did:plc:a");

		expect(left).toEqual([{ did: "did:plc:a" }]);
		expect(room.hasParticipant("did:plc:a")).toBe(false);
		expect(room.snapshotProducers()).toEqual([]);
	});
});

describe("VoiceRoom voice state", () => {
	it("starts a mic producer paused when the participant is already muted", async () => {
		const { room } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		await room.setServerState("did:plc:a", { muted: true });

		const producer = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		expect(producer.paused).toBe(true);
	});

	it("pauses an existing mic producer when muted and resumes it when unmuted", async () => {
		const { room } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		const producer = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		await room.setServerState("did:plc:a", { muted: true });
		expect(producer.paused).toBe(true);

		await room.setServerState("did:plc:a", { muted: false });
		expect(producer.paused).toBe(false);
	});

	it("does not pause a non mic producer when muted", async () => {
		const { room } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		const producer = await room.produce("did:plc:a", transport.id, {
			kind: "video",
			rtpParameters: {} as never,
			source: "screen",
		});

		await room.setServerState("did:plc:a", { muted: true });
		expect(producer.paused).toBe(false);
	});

	it("keeps screen share sound running when the sharer mutes", async () => {
		const { room } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		const screenSound = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "screen",
		});

		await room.setSelfState("did:plc:a", { muted: true });
		expect(screenSound.paused).toBe(false);

		await room.setSelfState("did:plc:a", { muted: false });
		expect(screenSound.paused).toBe(false);
	});

	it("resumes screen share sound when a server mute lifts while the sharer stays self-muted", async () => {
		const { room } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		const screenSound = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "screen",
		});

		await room.setSelfState("did:plc:a", { muted: true });
		await room.setServerState("did:plc:a", { muted: true });
		expect(screenSound.paused).toBe(true);

		await room.setServerState("did:plc:a", { muted: false });
		expect(screenSound.paused).toBe(false);
	});

	it("starts screen share sound unpaused while the sharer is muted", async () => {
		const { room } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		await room.setSelfState("did:plc:a", { muted: true });

		const screenSound = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "screen",
		});

		expect(screenSound.paused).toBe(false);
	});

	it("pauses consumers when deafened and refuses to resume them until undeafened", async () => {
		const { room } = await createRoom();
		const sendTransport = await room.createTransport("did:plc:speaker", "send");

		const producer = await room.produce("did:plc:speaker", sendTransport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		const recvTransport = await room.createTransport("did:plc:listener", "recv");

		const consumer = await room.consume("did:plc:listener", recvTransport.id, {
			producerId: producer.id,
			rtpCapabilities: {},
		});

		await room.setServerState("did:plc:listener", { deafened: true });
		expect(consumer.paused).toBe(true);

		await room.resumeConsumer("did:plc:listener", consumer.id);
		expect(consumer.paused).toBe(true);

		await room.setServerState("did:plc:listener", { deafened: false });
		await room.resumeConsumer("did:plc:listener", consumer.id);
		expect(consumer.paused).toBe(false);
	});

	it("keeps video running for a deafened listener", async () => {
		const { room } = await createRoom();
		const sendTransport = await room.createTransport("did:plc:sharer", "send");

		const producer = await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "video",
			rtpParameters: {} as never,
			source: "screen",
		});

		const recvTransport = await room.createTransport("did:plc:listener", "recv");

		const consumer = await room.consume("did:plc:listener", recvTransport.id, {
			producerId: producer.id,
			rtpCapabilities: {},
		});

		await room.setSelfState("did:plc:listener", { deafened: true });
		await room.resumeConsumer("did:plc:listener", consumer.id);
		expect(consumer.paused).toBe(false);

		await room.setSelfState("did:plc:listener", { deafened: false });
		await room.setSelfState("did:plc:listener", { deafened: true });
		expect(consumer.pause).not.toHaveBeenCalled();
	});

	it("asks for a keyframe when a video consumer resumes", async () => {
		const { room } = await createRoom();
		const sendTransport = await room.createTransport("did:plc:sharer", "send");

		const video = await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "video",
			rtpParameters: {} as never,
			source: "screen",
		});

		const audio = await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		const recvTransport = await room.createTransport("did:plc:viewer", "recv");

		const videoConsumer = await room.consume("did:plc:viewer", recvTransport.id, {
			producerId: video.id,
			rtpCapabilities: {},
		});

		const audioConsumer = await room.consume("did:plc:viewer", recvTransport.id, {
			producerId: audio.id,
			rtpCapabilities: {},
		});

		await room.resumeConsumer("did:plc:viewer", videoConsumer.id);
		await room.resumeConsumer("did:plc:viewer", audioConsumer.id);

		const fakeVideo = videoConsumer as unknown as { requestKeyFrame: ReturnType<typeof vi.fn> };
		const fakeAudio = audioConsumer as unknown as { requestKeyFrame: ReturnType<typeof vi.fn> };

		expect(fakeVideo.requestKeyFrame).toHaveBeenCalledTimes(1);
		expect(fakeAudio.requestKeyFrame).not.toHaveBeenCalled();
	});

	it("spaces keyframe requests for screen shares only", async () => {
		const { room } = await createRoom();
		const sendTransport = await room.createTransport("did:plc:sharer", "send");
		const produce = (sendTransport as unknown as { produce: ReturnType<typeof vi.fn> }).produce;

		await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "video",
			rtpParameters: {} as never,
			source: "screen",
		});

		await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "video",
			rtpParameters: {} as never,
			source: "camera",
		});

		expect(produce.mock.calls[0]?.[0]).toMatchObject({
			keyFrameRequestDelay: SCREEN_KEYFRAME_REQUEST_DELAY_MS,
		});

		expect(produce.mock.calls[1]?.[0]).not.toHaveProperty("keyFrameRequestDelay");
	});

	it("emits voice-state-changed with the resulting state and its origin", async () => {
		const { room } = await createRoom();
		const changes: unknown[] = [];

		room.on("voice-state-changed", (event) => changes.push(event));

		await room.createTransport("did:plc:a", "send");
		await room.setServerState("did:plc:a", { muted: true });
		await room.setSelfState("did:plc:a", { deafened: true });

		expect(changes).toEqual([
			{
				did: "did:plc:a",
				origin: "server",
				muted: true,
				deafened: false,
				serverMuted: true,
				serverDeafened: false,
			},
			{
				did: "did:plc:a",
				origin: "self",
				muted: true,
				deafened: true,
				serverMuted: true,
				serverDeafened: false,
			},
		]);

		expect(room.getVoiceState("did:plc:a")).toEqual({
			muted: true,
			deafened: true,
			serverMuted: true,
			serverDeafened: false,
		});
	});

	it("keeps a permission mute in place when a moderator unmutes", async () => {
		const { room } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		const mic = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		await room.setRestriction("did:plc:a", { muted: true, deafened: false });
		await room.setServerState("did:plc:a", { muted: true });
		await room.setServerState("did:plc:a", { muted: false });
		await room.setSelfState("did:plc:a", { muted: false });

		expect(mic.paused).toBe(true);

		expect(room.getVoiceState("did:plc:a")).toEqual({
			muted: true,
			deafened: false,
			serverMuted: true,
			serverDeafened: false,
		});

		await room.setRestriction("did:plc:a", { muted: false, deafened: false });

		expect(mic.paused).toBe(false);
		expect(room.getVoiceState("did:plc:a").serverMuted).toBe(false);
	});

	it("keeps a moderator mute in place when the permission comes back", async () => {
		const { room } = await createRoom();

		await room.createTransport("did:plc:a", "send");

		await room.setRestriction("did:plc:a", { muted: true, deafened: false });
		await room.setServerState("did:plc:a", { muted: true });
		await room.setRestriction("did:plc:a", { muted: false, deafened: false });

		expect(room.getVoiceState("did:plc:a")).toMatchObject({ muted: true, serverMuted: true });
	});

	it("silences only the microphone of a member without voice.speak", async () => {
		const { room } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		await room.setRestriction("did:plc:a", { muted: true, deafened: false });

		const mic = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		const screenSound = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "screen",
		});

		expect(mic.paused).toBe(true);
		expect(screenSound.paused).toBe(false);
	});

	it("deafens a member without voice.listen and still sends them video", async () => {
		const { room } = await createRoom();
		const sendTransport = await room.createTransport("did:plc:sharer", "send");

		const audio = await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		const video = await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "video",
			rtpParameters: {} as never,
			source: "camera",
		});

		const recvTransport = await room.createTransport("did:plc:listener", "recv");

		const audioConsumer = await room.consume("did:plc:listener", recvTransport.id, {
			producerId: audio.id,
			rtpCapabilities: {},
		});

		const videoConsumer = await room.consume("did:plc:listener", recvTransport.id, {
			producerId: video.id,
			rtpCapabilities: {},
		});

		await room.resumeConsumer("did:plc:listener", audioConsumer.id);
		await room.resumeConsumer("did:plc:listener", videoConsumer.id);

		await room.setRestriction("did:plc:listener", { muted: false, deafened: true });
		await room.setServerState("did:plc:listener", { deafened: false });
		await room.resumeConsumer("did:plc:listener", audioConsumer.id);

		expect(audioConsumer.paused).toBe(true);
		expect(videoConsumer.paused).toBe(false);

		expect(room.getVoiceState("did:plc:listener")).toMatchObject({
			deafened: true,
			serverDeafened: true,
		});

		await room.setRestriction("did:plc:listener", { muted: false, deafened: false });

		expect(audioConsumer.paused).toBe(false);
	});

	it("reports a silent default for a did that never joined", async () => {
		const { room } = await createRoom();

		expect(room.getVoiceState("did:plc:unknown")).toEqual({
			muted: false,
			deafened: false,
			serverMuted: false,
			serverDeafened: false,
		});
	});

	it("does not let a participant unmute themselves out of a server mute", async () => {
		const { room } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		const producer = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		await room.setServerState("did:plc:a", { muted: true });
		await room.setSelfState("did:plc:a", { muted: false });

		expect(producer.paused).toBe(true);
		expect(room.getVoiceState("did:plc:a")).toMatchObject({ muted: true, serverMuted: true });
	});

	it("keeps a self mute after a moderator lifts a server mute", async () => {
		const { room } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		const producer = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		await room.setSelfState("did:plc:a", { muted: true });
		await room.setServerState("did:plc:a", { muted: true });
		await room.setServerState("did:plc:a", { muted: false });

		expect(producer.paused).toBe(true);
		expect(room.getVoiceState("did:plc:a")).toMatchObject({ muted: true, serverMuted: false });
	});
});

describe("VoiceRoom speaking detection", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("emits speaking-changed start immediately and stop after the debounce window", async () => {
		const rawRouter = createFakeRouter();

		const room = await VoiceRoom.create(asRouter(rawRouter), "channel", {
			webRtcTransportOptions,
			speakingDebounceMs: 1_000,
		});

		const events: unknown[] = [];

		room.on("speaking-changed", (event) => events.push(event));

		const transport = await room.createTransport("did:plc:a", "send");

		const producer = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		rawRouter.audioLevelObserver.emit("volumes", [{ producer: { id: producer.id }, volume: -20 }]);
		expect(events).toEqual([{ did: "did:plc:a", speaking: true }]);

		rawRouter.audioLevelObserver.emit("silence");
		expect(events).toEqual([{ did: "did:plc:a", speaking: true }]);

		await vi.advanceTimersByTimeAsync(1_000);

		expect(events).toEqual([
			{ did: "did:plc:a", speaking: true },
			{ did: "did:plc:a", speaking: false },
		]);
	});

	it("stops a speaker that leaves mid-word", async () => {
		const rawRouter = createFakeRouter();

		const room = await VoiceRoom.create(asRouter(rawRouter), "channel", {
			webRtcTransportOptions,
			speakingDebounceMs: 1_000,
		});

		const events: unknown[] = [];

		room.on("speaking-changed", (event) => events.push(event));

		const transport = await room.createTransport("did:plc:a", "send");

		const producer = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		rawRouter.audioLevelObserver.emit("volumes", [{ producer: { id: producer.id }, volume: -20 }]);
		await room.leave("did:plc:a");

		expect(events).toEqual([
			{ did: "did:plc:a", speaking: true },
			{ did: "did:plc:a", speaking: false },
		]);
	});

	it("lets setSpeaking override the level observer for that peer only", async () => {
		const rawRouter = createFakeRouter();

		const room = await VoiceRoom.create(asRouter(rawRouter), "channel", {
			webRtcTransportOptions,
			speakingDebounceMs: 1_000,
		});

		const events: unknown[] = [];

		room.on("speaking-changed", (event) => events.push(event));

		const transportA = await room.createTransport("did:plc:a", "send");

		const producerA = await room.produce("did:plc:a", transportA.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		const transportB = await room.createTransport("did:plc:b", "send");

		const producerB = await room.produce("did:plc:b", transportB.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		rawRouter.audioLevelObserver.emit("volumes", [{ producer: { id: producerA.id }, volume: -20 }]);
		expect(events).toEqual([{ did: "did:plc:a", speaking: true }]);

		room.setSpeaking("did:plc:a", false);

		expect(events).toEqual([
			{ did: "did:plc:a", speaking: true },
			{ did: "did:plc:a", speaking: false },
		]);

		rawRouter.audioLevelObserver.emit("volumes", [
			{ producer: { id: producerA.id }, volume: -20 },
			{ producer: { id: producerB.id }, volume: -20 },
		]);

		expect(events).toEqual([
			{ did: "did:plc:a", speaking: true },
			{ did: "did:plc:a", speaking: false },
			{ did: "did:plc:b", speaking: true },
		]);

		room.setSpeaking("did:plc:a", true);
		rawRouter.audioLevelObserver.emit("silence");
		await vi.advanceTimersByTimeAsync(1_000);

		expect(events).toEqual([
			{ did: "did:plc:a", speaking: true },
			{ did: "did:plc:a", speaking: false },
			{ did: "did:plc:b", speaking: true },
			{ did: "did:plc:a", speaking: true },
			{ did: "did:plc:b", speaking: false },
		]);
	});

	it("forces a client-reported speaker to false on self mute and server mute", async () => {
		const rawRouter = createFakeRouter();

		const room = await VoiceRoom.create(asRouter(rawRouter), "channel", {
			webRtcTransportOptions,
		});

		const events: unknown[] = [];

		room.on("speaking-changed", (event) => events.push(event));
		await room.createTransport("did:plc:a", "send");

		room.setSpeaking("did:plc:a", true);
		await room.setSelfState("did:plc:a", { muted: true });
		room.setSpeaking("did:plc:a", true);
		await room.setSelfState("did:plc:a", { muted: false });
		room.setSpeaking("did:plc:a", true);
		await room.setServerState("did:plc:a", { muted: true });

		expect(events).toEqual([
			{ did: "did:plc:a", speaking: true },
			{ did: "did:plc:a", speaking: false },
			{ did: "did:plc:a", speaking: true },
			{ did: "did:plc:a", speaking: false },
		]);
	});
});

describe("VoiceRoom transport lifecycle", () => {
	let router: ReturnType<typeof createFakeRouter>;

	beforeEach(() => {
		router = createFakeRouter();
	});

	it("rejects work against a closed room", async () => {
		const { room } = await createRoom(router);

		await room.close();
		await expect(room.createTransport("did:plc:a", "send")).rejects.toThrow(/closed/);
	});

	it("closes a transport mediasoup reports as dead, and drops its producers", async () => {
		const { room } = await createRoom(router);
		const rawTransport = createFakeTransport();

		router.createWebRtcTransport.mockResolvedValueOnce(rawTransport);

		const transport = await room.createTransport("did:plc:a", "send");

		await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		rawTransport.emit("dtlsstatechange", "closed");

		expect(rawTransport.close).toHaveBeenCalled();
		expect(room.snapshotProducers()).toEqual([]);

		await expect(room.connectTransport("did:plc:a", rawTransport.id, {} as never)).rejects.toThrow(
			/no transport/,
		);
	});

	it("closes a transport that fails ice, not only one that closes", async () => {
		const { room } = await createRoom(router);
		const rawTransport = createFakeTransport();

		router.createWebRtcTransport.mockResolvedValueOnce(rawTransport);

		await room.createTransport("did:plc:a", "send");
		rawTransport.emit("dtlsstatechange", "failed");

		expect(rawTransport.close).toHaveBeenCalled();
	});
});

describe("VoiceRoom moderation", () => {
	it("keeps a server mute across a rejoin", async () => {
		const { room } = await createRoom();

		await room.createTransport("did:plc:a", "send");
		await room.setServerState("did:plc:a", { muted: true });

		await room.leave("did:plc:a");

		const transport = await room.createTransport("did:plc:a", "send");

		const producer = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		expect(room.getVoiceState("did:plc:a")).toMatchObject({ muted: true, serverMuted: true });
		expect(producer.paused).toBe(true);
	});

	it("pauses every audio producer a mute applies to, whatever its source", async () => {
		const { room } = await createRoom();
		const transport = await room.createTransport("did:plc:a", "send");

		const screenAudio = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "screen",
		});

		await room.setServerState("did:plc:a", { muted: true });

		expect(screenAudio.paused).toBe(true);
	});

	it("records a mute for someone who has joined but carries no media yet", async () => {
		const { room } = await createRoom();

		await room.setServerState("did:plc:a", { muted: true });

		const transport = await room.createTransport("did:plc:a", "send");

		const producer = await room.produce("did:plc:a", transport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		expect(producer.paused).toBe(true);
	});
});

describe("VoiceRoom participant creation", () => {
	it("does not invent a participant from a frame naming an unknown transport", async () => {
		const { room } = await createRoom();
		const joined: string[] = [];

		room.on("participant-joined", ({ did }) => joined.push(did));

		await expect(
			room.consume("did:plc:a", "nope", { producerId: "x", rtpCapabilities: {} as never }),
		).rejects.toThrow(/no participant/);

		expect(joined).toEqual([]);
		expect(room.hasParticipant("did:plc:a")).toBe(false);
	});
});

describe("VoiceRoom codec support", () => {
	async function shareScreen(rawRouter = createFakeRouter()) {
		const { room } = await createRoom(rawRouter);
		const sendTransport = await room.createTransport("did:plc:sharer", "send");

		const screen = await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "video",
			rtpParameters: {} as never,
			source: "screen",
		});

		const recvTransport = await room.createTransport("did:plc:viewer", "recv");
		const reports: Array<{ did: string; producerId: string }> = [];

		room.on("codec-unsupported", (event) => reports.push(event));

		return { room, rawRouter, sendTransport, screen, recvTransport, reports };
	}

	it("consumes a screen share the viewer can decode without reporting anything", async () => {
		const { room, rawRouter, screen, recvTransport, reports } = await shareScreen();

		const consumer = await room.consume("did:plc:viewer", recvTransport.id, {
			producerId: screen.id,
			rtpCapabilities: {},
		});

		expect(consumer.producerId).toBe(screen.id);

		expect(rawRouter.canConsume).toHaveBeenCalledWith({
			producerId: screen.id,
			rtpCapabilities: {},
		});

		expect(reports).toEqual([]);
	});

	it("refuses a screen share the viewer cannot decode and tells its owner once", async () => {
		const { room, rawRouter, screen, recvTransport, reports } = await shareScreen();

		rawRouter.canConsume.mockReturnValue(false);

		const consume = (recvTransport as unknown as { consume: ReturnType<typeof vi.fn> }).consume;

		for (let attempt = 0; attempt < 3; attempt += 1) {
			await expect(
				room.consume("did:plc:viewer", recvTransport.id, {
					producerId: screen.id,
					rtpCapabilities: {},
				}),
			).rejects.toThrow(/cannot decode/);
		}

		expect(consume).not.toHaveBeenCalled();
		expect(reports).toEqual([{ did: "did:plc:sharer", producerId: screen.id }]);
	});

	it("tells the owner once even when several viewers cannot decode the screen share", async () => {
		const { room, rawRouter, screen, recvTransport, reports } = await shareScreen();

		rawRouter.canConsume.mockReturnValue(false);

		const secondTransport = await room.createTransport("did:plc:second", "recv");

		await expect(
			room.consume("did:plc:viewer", recvTransport.id, {
				producerId: screen.id,
				rtpCapabilities: {},
			}),
		).rejects.toThrow();

		await expect(
			room.consume("did:plc:second", secondTransport.id, {
				producerId: screen.id,
				rtpCapabilities: {},
			}),
		).rejects.toThrow();

		expect(reports).toHaveLength(1);
	});

	it("reports a new screen share producer again after the old one closed", async () => {
		const { room, rawRouter, sendTransport, screen, recvTransport, reports } = await shareScreen();

		rawRouter.canConsume.mockReturnValue(false);

		await expect(
			room.consume("did:plc:viewer", recvTransport.id, {
				producerId: screen.id,
				rtpCapabilities: {},
			}),
		).rejects.toThrow();

		room.closeProducer("did:plc:sharer", screen.id);

		const next = await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "video",
			rtpParameters: {} as never,
			source: "screen",
		});

		await expect(
			room.consume("did:plc:viewer", recvTransport.id, {
				producerId: next.id,
				rtpCapabilities: {},
			}),
		).rejects.toThrow();

		expect(reports).toEqual([
			{ did: "did:plc:sharer", producerId: screen.id },
			{ did: "did:plc:sharer", producerId: next.id },
		]);
	});

	it("leaves microphone and camera consumption to mediasoup", async () => {
		const { room, rawRouter, sendTransport, recvTransport, reports } = await shareScreen();

		rawRouter.canConsume.mockReturnValue(false);

		const camera = await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "video",
			rtpParameters: {} as never,
			source: "camera",
		});

		const mic = await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		const cameraConsumer = await room.consume("did:plc:viewer", recvTransport.id, {
			producerId: camera.id,
			rtpCapabilities: {},
		});

		const micConsumer = await room.consume("did:plc:viewer", recvTransport.id, {
			producerId: mic.id,
			rtpCapabilities: {},
		});

		expect(cameraConsumer.producerId).toBe(camera.id);
		expect(micConsumer.producerId).toBe(mic.id);
		expect(rawRouter.canConsume).not.toHaveBeenCalled();
		expect(reports).toEqual([]);
	});
});

type FakeConsumer = ReturnType<typeof createFakeConsumer>;

async function consumeMedia(source: "camera" | "screen" = "camera") {
	const { room, rawRouter } = await createRoom();
	const sendTransport = await room.createTransport("did:plc:sharer", "send");

	const video = await room.produce("did:plc:sharer", sendTransport.id, {
		kind: "video",
		rtpParameters: {} as never,
		source,
	});

	const audio = await room.produce("did:plc:sharer", sendTransport.id, {
		kind: "audio",
		rtpParameters: {} as never,
		source: "mic",
	});

	const recvTransport = await room.createTransport("did:plc:viewer", "recv");

	const videoConsumer = await room.consume("did:plc:viewer", recvTransport.id, {
		producerId: video.id,
		rtpCapabilities: {},
	});

	const audioConsumer = await room.consume("did:plc:viewer", recvTransport.id, {
		producerId: audio.id,
		rtpCapabilities: {},
	});

	return {
		room,
		rawRouter,
		sendTransport,
		recvTransport,
		video,
		videoConsumer: videoConsumer as unknown as FakeConsumer,
		audioConsumer: audioConsumer as unknown as FakeConsumer,
	};
}

describe("VoiceRoom producer demand", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	async function shareLayers() {
		const { room } = await createRoom();
		const sendTransport = await room.createTransport("did:plc:sharer", "send");
		const demands: number[] = [];

		room.on("producer-demand", (event) => demands.push(event.maxSpatialLayer));

		const video = await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "video",
			rtpParameters: { encodings: [{}, {}] } as never,
			source: "screen",
		});

		const recvTransport = await room.createTransport("did:plc:viewer", "recv");

		const consumer = await room.consume("did:plc:viewer", recvTransport.id, {
			producerId: video.id,
			rtpCapabilities: {},
		});

		return { room, video, consumer, demands };
	}

	it("tells the sharer when nobody watches and when a viewer starts", async () => {
		const { room, consumer, demands } = await shareLayers();

		await vi.advanceTimersByTimeAsync(DEMAND_FALL_DELAY_MS);

		expect(demands).toEqual([-1]);

		await room.resumeConsumer("did:plc:viewer", consumer.id);

		expect(demands).toEqual([-1, 1]);
	});

	it("follows the highest layer a viewer prefers", async () => {
		const { room, consumer, demands } = await shareLayers();

		await room.resumeConsumer("did:plc:viewer", consumer.id);

		await room.setConsumerPreference("did:plc:viewer", consumer.id, {
			spatialLayer: 0,
			paused: false,
		});

		await vi.advanceTimersByTimeAsync(DEMAND_FALL_DELAY_MS);

		expect(demands).toEqual([0]);

		await room.setConsumerPreference("did:plc:viewer", consumer.id, {
			spatialLayer: 0,
			paused: true,
		});

		await vi.advanceTimersByTimeAsync(DEMAND_FALL_DELAY_MS);

		expect(demands).toEqual([0, -1]);
	});

	it("samples the codec, demand and viewer layer of a video producer", async () => {
		const { room } = await createRoom();
		const sendTransport = await room.createTransport("did:plc:sharer", "send");

		const video = await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "video",
			rtpParameters: { codecs: [{ mimeType: "video/AV1" }], encodings: [{}, {}] } as never,
			source: "screen",
		});

		const recvTransport = await room.createTransport("did:plc:viewer", "recv");

		await room.consume("did:plc:viewer", recvTransport.id, {
			producerId: video.id,
			rtpCapabilities: {},
		});

		await vi.advanceTimersByTimeAsync(DEMAND_FALL_DELAY_MS);

		expect(await room.videoStats()).toEqual({
			producers: [{ source: "screen", codec: "av1", bitrate: 32_000, score: 10, demand: "none" }],
			consumers: [{ source: "screen", layer: "paused" }],
		});
	});

	it("samples the packet loss of senders and viewers", async () => {
		const { room, consumer } = await shareLayers();

		await room.resumeConsumer("did:plc:viewer", consumer.id);

		expect(await room.packetLossStats()).toEqual([
			{ received: 0.25, sent: 0 },
			{ received: 0, sent: 0.5 },
		]);
	});

	it("drops the demand when the last viewer leaves", async () => {
		const { room, consumer, demands } = await shareLayers();

		await room.resumeConsumer("did:plc:viewer", consumer.id);
		await room.leave("did:plc:viewer");
		await vi.advanceTimersByTimeAsync(DEMAND_FALL_DELAY_MS);

		expect(demands).toEqual([-1]);
	});
});

describe("VoiceRoom consumer preferences", () => {
	it("sets the preferred layers of a simulcast consumer", async () => {
		const { room, videoConsumer } = await consumeMedia();

		await room.setConsumerPreference("did:plc:viewer", videoConsumer.id, {
			spatialLayer: 1,
			temporalLayer: 2,
			paused: false,
		});

		expect(videoConsumer.setPreferredLayers).toHaveBeenCalledWith({
			spatialLayer: 1,
			temporalLayer: 2,
		});
	});

	it("leaves the temporal layer to mediasoup when the viewer names none", async () => {
		const { room, videoConsumer } = await consumeMedia();

		await room.setConsumerPreference("did:plc:viewer", videoConsumer.id, {
			spatialLayer: 0,
			paused: false,
		});

		expect(videoConsumer.setPreferredLayers).toHaveBeenCalledWith({ spatialLayer: 0 });
	});

	it("skips layers for a consumer of a single layer producer", async () => {
		const { room, rawRouter } = await createRoom();
		const sendTransport = await room.createTransport("did:plc:sharer", "send");

		const video = await room.produce("did:plc:sharer", sendTransport.id, {
			kind: "video",
			rtpParameters: {} as never,
			source: "camera",
		});

		const rawRecv = createFakeTransport();
		const simple = createFakeConsumer(video.id, "video", "simple");

		rawRecv.consume.mockResolvedValueOnce(simple);
		rawRouter.createWebRtcTransport.mockResolvedValueOnce(rawRecv);

		const recvTransport = await room.createTransport("did:plc:viewer", "recv");

		await room.consume("did:plc:viewer", recvTransport.id, {
			producerId: video.id,
			rtpCapabilities: {},
		});

		await room.setConsumerPreference("did:plc:viewer", simple.id, {
			spatialLayer: 2,
			paused: false,
		});

		expect(simple.setPreferredLayers).not.toHaveBeenCalled();
		expect(simple.paused).toBe(false);
	});

	it("pauses a video consumer and resumes it with a keyframe", async () => {
		const { room, videoConsumer } = await consumeMedia();

		await room.resumeConsumer("did:plc:viewer", videoConsumer.id);
		videoConsumer.requestKeyFrame.mockClear();

		await room.setConsumerPreference("did:plc:viewer", videoConsumer.id, {
			spatialLayer: 0,
			paused: true,
		});

		expect(videoConsumer.paused).toBe(true);
		expect(videoConsumer.requestKeyFrame).not.toHaveBeenCalled();

		await room.setConsumerPreference("did:plc:viewer", videoConsumer.id, {
			spatialLayer: 2,
			paused: false,
		});

		expect(videoConsumer.paused).toBe(false);
		expect(videoConsumer.requestKeyFrame).toHaveBeenCalledTimes(1);
	});

	it("does not ask for a keyframe when a running consumer only changes layers", async () => {
		const { room, videoConsumer } = await consumeMedia();

		await room.resumeConsumer("did:plc:viewer", videoConsumer.id);
		videoConsumer.requestKeyFrame.mockClear();

		await room.setConsumerPreference("did:plc:viewer", videoConsumer.id, {
			spatialLayer: 1,
			paused: false,
		});

		expect(videoConsumer.resume).toHaveBeenCalledTimes(1);
		expect(videoConsumer.requestKeyFrame).not.toHaveBeenCalled();
	});

	it("keeps a viewer paused consumer paused through resumeConsumer", async () => {
		const { room, videoConsumer } = await consumeMedia();

		await room.setConsumerPreference("did:plc:viewer", videoConsumer.id, {
			spatialLayer: 0,
			paused: true,
		});

		await room.resumeConsumer("did:plc:viewer", videoConsumer.id);

		expect(videoConsumer.paused).toBe(true);
	});

	it("never resumes a consumer that deafen keeps paused", async () => {
		const { room, audioConsumer } = await consumeMedia();

		await room.resumeConsumer("did:plc:viewer", audioConsumer.id);
		await room.setSelfState("did:plc:viewer", { deafened: true });
		audioConsumer.resume.mockClear();

		await room.setConsumerPreference("did:plc:viewer", audioConsumer.id, {
			spatialLayer: 0,
			paused: false,
		});

		expect(audioConsumer.paused).toBe(true);
		expect(audioConsumer.resume).not.toHaveBeenCalled();
	});

	it("keeps a viewer paused consumer paused when the viewer undeafens", async () => {
		const { room, audioConsumer } = await consumeMedia();

		await room.resumeConsumer("did:plc:viewer", audioConsumer.id);

		await room.setConsumerPreference("did:plc:viewer", audioConsumer.id, {
			spatialLayer: 0,
			paused: true,
		});

		await room.setSelfState("did:plc:viewer", { deafened: true });
		await room.setSelfState("did:plc:viewer", { deafened: false });

		expect(audioConsumer.paused).toBe(true);
	});

	it("keeps video preferences independent of deafen", async () => {
		const { room, videoConsumer } = await consumeMedia();

		await room.setSelfState("did:plc:viewer", { deafened: true });

		await room.setConsumerPreference("did:plc:viewer", videoConsumer.id, {
			spatialLayer: 2,
			paused: false,
		});

		expect(videoConsumer.paused).toBe(false);
	});

	it("rejects a preference for a consumer another participant owns", async () => {
		const { room, sendTransport, video, videoConsumer } = await consumeMedia();

		await room.consume("did:plc:sharer", sendTransport.id, {
			producerId: video.id,
			rtpCapabilities: {},
		});

		await expect(
			room.setConsumerPreference("did:plc:sharer", videoConsumer.id, {
				spatialLayer: 0,
				paused: true,
			}),
		).rejects.toThrow(/no consumer/);

		expect(videoConsumer.pause).not.toHaveBeenCalled();
		expect(videoConsumer.setPreferredLayers).not.toHaveBeenCalled();
	});

	it("rejects a preference from someone who is not in the room", async () => {
		const { room, videoConsumer } = await consumeMedia();

		await expect(
			room.setConsumerPreference("did:plc:stranger", videoConsumer.id, {
				spatialLayer: 0,
				paused: true,
			}),
		).rejects.toThrow(/no participant/);
	});
});

describe("VoiceRoom bandwidth", () => {
	it("gives screen share consumers a higher priority than cameras", async () => {
		const screen = await consumeMedia("screen");
		const camera = await consumeMedia("camera");

		expect(screen.videoConsumer.setPriority).toHaveBeenCalledWith(SCREEN_CONSUMER_PRIORITY);
		expect(SCREEN_CONSUMER_PRIORITY).toBeGreaterThan(1);
		expect(camera.videoConsumer.setPriority).not.toHaveBeenCalled();
		expect(screen.audioConsumer.setPriority).not.toHaveBeenCalled();
	});

	it("caps the incoming bitrate of send transports only", async () => {
		const { room, rawRouter } = await createRoom();
		const rawSend = createFakeTransport();
		const rawRecv = createFakeTransport();

		rawRouter.createWebRtcTransport.mockResolvedValueOnce(rawSend);
		rawRouter.createWebRtcTransport.mockResolvedValueOnce(rawRecv);

		await room.createTransport("did:plc:a", "send");
		await room.createTransport("did:plc:a", "recv");

		expect(rawSend.setMaxIncomingBitrate).toHaveBeenCalledWith(SEND_MAX_INCOMING_BITRATE);
		expect(rawRecv.setMaxIncomingBitrate).not.toHaveBeenCalled();
	});
});

describe("VoiceRoom across workers", () => {
	async function spreadRoom(participantsPerRouter = 2) {
		const primary = createFakeRouter();
		const extras: ReturnType<typeof createFakeRouter>[] = [];

		const extraRouter = vi.fn(async (_busy: readonly number[]) => {
			const router = createFakeRouter();

			extras.push(router);

			return { router: asRouter(router), webRtcTransportOptions, worker: extras.length };
		});

		const room = await VoiceRoom.create(asRouter(primary), "at://did:plc:c/vc", {
			webRtcTransportOptions,
			worker: 0,
			extraRouter,
			participantsPerRouter,
			maxRouters: 3,
		});

		return { room, primary, extras, extraRouter };
	}

	it("keeps a small call on one worker", async () => {
		const { room, extraRouter } = await spreadRoom();

		await room.createTransport("did:plc:a", "send");
		await room.createTransport("did:plc:b", "send");

		expect(room.routerCount).toBe(1);
		expect(extraRouter).not.toHaveBeenCalled();
	});

	it("takes another worker once a router is full, and stops at the worker count", async () => {
		const { room, extraRouter } = await spreadRoom(1);

		await room.createTransport("did:plc:a", "send");
		await room.createTransport("did:plc:b", "send");
		await room.createTransport("did:plc:c", "send");
		await room.createTransport("did:plc:d", "send");

		expect(extraRouter).toHaveBeenNthCalledWith(1, [0]);
		expect(extraRouter).toHaveBeenNthCalledWith(2, [0, 1]);
		expect(room.routerCount).toBe(3);
		expect(room.routerLoad()).toEqual([2, 1, 1]);
	});

	it("pipes every producer into every other router of the call", async () => {
		const { room, primary, extras } = await spreadRoom(1);

		const sendA = await room.createTransport("did:plc:a", "send");

		await room.produce("did:plc:a", sendA.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		const sendB = await room.createTransport("did:plc:b", "send");

		const fromB = await room.produce("did:plc:b", sendB.id, {
			kind: "audio",
			rtpParameters: {} as never,
			source: "mic",
		});

		const extra = extras[0];

		expect(primary.pipeToRouter).toHaveBeenCalledWith(
			expect.objectContaining({ router: asRouter(extra as ReturnType<typeof createFakeRouter>) }),
		);

		expect(extra?.pipeToRouter).toHaveBeenCalledWith({
			producerId: fromB.id,
			router: asRouter(primary),
		});

		expect(primary.audioLevelObserver.addProducer).toHaveBeenCalledWith({
			producerId: fromB.id,
		});
	});

	it("closes an extra router once its last participant leaves", async () => {
		const { room, extras } = await spreadRoom(1);

		await room.createTransport("did:plc:a", "send");
		await room.createTransport("did:plc:b", "send");
		await room.leave("did:plc:b");

		expect(extras[0]?.close).toHaveBeenCalled();
		expect(room.routerCount).toBe(1);
	});

	it("drops the call when a worker under an extra router dies", async () => {
		const { room, extras } = await spreadRoom(1);
		const lost = vi.fn();

		room.on("router-lost", lost);
		await room.createTransport("did:plc:a", "send");
		await room.createTransport("did:plc:b", "send");
		extras[0]?.killWorker();

		expect(lost).toHaveBeenCalled();
	});
});
