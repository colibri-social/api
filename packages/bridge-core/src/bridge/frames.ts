import type { MessageView, ThreadView } from "../client.js";
import type { MessageRef } from "../connector.js";
import { frameKind, type ServerFrame } from "../events.js";
import { BoundedSet } from "../open.js";
import type { BridgeCore } from "./core.js";
import type { OpenFrames } from "./open-frames.js";
import type { Outbound } from "./outbound.js";

const ECHO_CAPACITY = 1000;

export class FrameRouter {
	private readonly deliveredCreates = new BoundedSet(ECHO_CAPACITY);

	constructor(
		private readonly core: BridgeCore,
		private readonly outbound: Outbound,
		private readonly openFrames: OpenFrames,
		private readonly onBridgeEvent: (frame: ServerFrame) => void,
	) {}

	route(frame: ServerFrame): void {
		switch (frameKind(frame)) {
			case "bridgeEvent":
				this.onBridgeEvent(frame);

				return;
			case "messageEvent":
				this.onMessageFrame(frame);

				return;
			case "reactionEvent":
				this.onReactionFrame(frame);

				return;
			case "threadEvent":
				this.onThreadFrame(frame);

				return;
			case "labelEvent":
				this.onLabelFrame(frame);

				return;
			case "error":
				this.core.log.warn({ frame }, "bridge.stream.error");

				return;
			default:
				return;
		}
	}

	private onMessageFrame(frame: ServerFrame): void {
		const core = this.core;

		if (frame.imported === true) return;

		const channel = frame.channel as string;

		if (this.isRepeatedCreate(frame)) {
			core.log.debug({ channel }, "bridge.duplicateCreateSkipped");

			return;
		}

		this.openFrames.message(frame);

		for (const portal of core.portalsFor(channel)) {
			void core.queues.run(portal.key, () =>
				core.guard(portal, `colibri.message.${String(frame.event)}`, async () => {
					if (frame.event === "delete") {
						const subject = frame.subject as { did: string; rkey: string };

						await this.outbound.delete(portal, subject);

						return;
					}

					await this.outbound.message(
						portal,
						frame.message as MessageView,
						frame.event === "update" ? "update" : "live",
					);
				}),
			);
		}
	}

	private messageFrameKey(frame: ServerFrame): string | null {
		const message = frame.message as MessageView | undefined;
		const subject = frame.subject as MessageRef | undefined;
		const did = message?.author?.did ?? subject?.did;
		const rkey = message?.rkey ?? subject?.rkey;

		return did && rkey ? `${String(frame.channel)}|${did}|${rkey}` : null;
	}

	private isRepeatedCreate(frame: ServerFrame): boolean {
		const key = this.messageFrameKey(frame);

		if (!key) return false;

		if (frame.event === "delete") {
			this.deliveredCreates.take(key);

			return false;
		}

		if (frame.event !== "create") return false;
		if (this.deliveredCreates.has(key)) return true;

		this.deliveredCreates.add(key);

		return false;
	}

	private onReactionFrame(frame: ServerFrame): void {
		const core = this.core;
		const channel = frame.channel as string;

		this.openFrames.reaction(frame);

		for (const portal of core.portalsFor(channel)) {
			void core.queues.run(portal.key, () =>
				core.guard(portal, `colibri.reaction.${String(frame.event)}`, () =>
					this.outbound.reaction(portal, frame),
				),
			);
		}
	}

	private onThreadFrame(frame: ServerFrame): void {
		const core = this.core;

		this.openFrames.thread(frame);

		const action = `colibri.thread.${String(frame.event)}`;

		if (frame.event === "create" || frame.event === "update") {
			const thread = frame.thread as ThreadView | undefined;

			if (!thread) return;

			for (const parent of core.byChannel.get(thread.channel) ?? []) {
				void core.queues.run(parent.key, () =>
					core.guard(parent, action, () => this.outbound.thread(parent, thread)),
				);
			}

			return;
		}

		if (frame.event !== "delete" || typeof frame.space !== "string") return;

		const space = frame.space;

		for (const portal of core.threads.get(space) ?? []) {
			void core.queues.run(portal.key, () =>
				core.guard(portal, action, () => this.outbound.threadDelete(space, portal)),
			);
		}
	}

	private onLabelFrame(frame: ServerFrame): void {
		const core = this.core;

		if (frame.event !== "create" || frame.val !== "hidden") return;

		const subject = frame.subject as { did?: string; collection?: string; rkey?: string };

		if (subject.collection !== "social.colibri.beta.message" || !subject.did || !subject.rkey) {
			return;
		}

		const target = { did: subject.did, rkey: subject.rkey };

		this.deliveredCreates.take(`${String(frame.space)}|${target.did}|${target.rkey}`);
		this.openFrames.label(frame.space as string, target);

		for (const portal of core.portalsFor(frame.space as string)) {
			void core.queues.run(portal.key, () =>
				core.guard(portal, "colibri.label.hidden", () => this.outbound.hide(portal, target)),
			);
		}
	}
}
