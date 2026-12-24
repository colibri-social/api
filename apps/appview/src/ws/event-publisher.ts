import { has } from "@colibri-social/community";
import type { Permission } from "@colibri-social/lexicons";
import type { AppContext } from "../context.js";
import {
	type ChannelFrame,
	type Connection,
	type FrameForViewer,
	isOpen,
	type ServerFrame,
} from "./connection.js";
import {
	bridgeTopic,
	channelTopic,
	communityTopic,
	type Topic,
	TopicIndex,
	userTopic,
} from "./topics.js";

const VIEWERS_PER_BATCH = 500;

const batchesOf = <T>(items: readonly T[], size: number): T[][] => {
	return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
		items.slice(index * size, (index + 1) * size),
	);
};

export class EventPublisher {
	protected readonly topics = new TopicIndex<Connection>();

	constructor(protected readonly ctx: AppContext) {}

	publishTo(topics: readonly Topic[], frame: ServerFrame): void {
		const payload = JSON.stringify(frame);
		const seen = new Set<Connection>();

		for (const topic of topics) {
			for (const connection of this.topics.subscribersOf(topic)) {
				if (seen.has(connection)) continue;

				seen.add(connection);

				if (connection.socket.readyState === connection.socket.OPEN) {
					connection.socket.send(payload);
				}
			}
		}
	}

	publish(topic: Topic, frame: ServerFrame): void {
		const payload = JSON.stringify(frame);

		for (const connection of this.topics.subscribersOf(topic)) {
			if (connection.socket.readyState === connection.socket.OPEN) connection.socket.send(payload);
		}
	}

	publishToCommunity(community: string, frame: ServerFrame): void {
		this.publish(communityTopic(community), frame);
	}

	async publishToCommunityPermission(
		community: string,
		permission: Permission,
		frame: ServerFrame,
	): Promise<void> {
		const subscribers = [...this.topics.subscribersOf(communityTopic(community))];

		if (subscribers.length === 0) return;

		const payload = JSON.stringify(frame);
		const allowed = new Map<string, boolean>();

		for (const connection of subscribers) {
			if (connection.socket.readyState !== connection.socket.OPEN) continue;

			let permitted = allowed.get(connection.did);

			if (permitted === undefined) {
				const authz = await this.ctx.loader.authz(community, connection.did);

				permitted = has(authz, permission);
				allowed.set(connection.did, permitted);
			}

			if (permitted) connection.socket.send(payload);
		}
	}

	async publishToCommunityViewers(
		community: string,
		build: (did: string) => Promise<ServerFrame | null>,
	): Promise<void> {
		const topic = communityTopic(community);
		const viewers = Map.groupBy(this.topics.subscribersOf(topic), ({ did }) => did);
		const failures: { viewer: string; error: unknown }[] = [];

		const canReceive = (connection: Connection): boolean => {
			return isOpen(connection) && this.topics.subscribersOf(topic).has(connection);
		};

		const sendTo = async (did: string, connections: readonly Connection[]): Promise<void> => {
			if (!connections.some(canReceive)) return;

			const frame = await build(did);

			if (!frame) return;

			const payload = JSON.stringify(frame);

			for (const connection of connections) {
				if (canReceive(connection)) connection.socket.send(payload);
			}
		};

		for (const batch of batchesOf([...viewers], VIEWERS_PER_BATCH)) {
			await Promise.all(
				batch.map(([viewer, connections]) =>
					sendTo(viewer, connections).catch((error: unknown) => {
						failures.push({ viewer, error });
					}),
				),
			);
		}

		if (failures[0]) {
			const { viewer, error } = failures[0];

			this.ctx.log.error(
				{ community, failed: failures.length, viewer, err: error },
				"events.viewersSkipped",
			);
		}
	}

	async publishToBridges(
		community: string,
		build: (did: string) => Promise<ServerFrame | null>,
	): Promise<void> {
		const payloads = new Map<string, string | null>();

		for (const connection of [...this.topics.subscribersOf(bridgeTopic(community))]) {
			if (connection.socket.readyState !== connection.socket.OPEN) continue;

			if (!payloads.has(connection.did)) {
				const frame = await build(connection.did);

				payloads.set(connection.did, frame ? JSON.stringify(frame) : null);
			}

			const payload = payloads.get(connection.did);

			if (payload) connection.socket.send(payload);
		}
	}

	publishToChannel(space: string, frame: ChannelFrame, except?: string): void {
		const shared = typeof frame === "function" ? null : JSON.stringify(frame);

		for (const connection of this.topics.subscribersOf(channelTopic(space))) {
			if (except !== undefined && connection.did === except) continue;
			if (connection.socket.readyState !== connection.socket.OPEN) continue;

			connection.socket.send(shared ?? JSON.stringify((frame as FrameForViewer)(connection.did)));
		}
	}

	publishToUser(did: string, frame: ServerFrame): void {
		this.publish(userTopic(did), frame);
	}
}
