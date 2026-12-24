import { decideSpaceAccess } from "@colibri-social/community";
import { isThreadSpaceType, spaceTypeOf } from "@colibri-social/lexicons";
import { parseSpaceRef, tryParseSpaceRef } from "@colibri-social/space";
import { channelEvent, communityEvent, threadEvent } from "../announce.js";
import type { AppContext } from "../context.js";
import { ActorViews } from "../views/actor.js";
import { type ChannelView, CommunityViews } from "../views/community.js";
import { type Connection, sendFrame } from "./connection.js";
import {
	bridgeTopic,
	channelTopic,
	communityTopic,
	type Topic,
	type TopicIndex,
} from "./topics.js";

const accessSignature = (view: ChannelView) => {
	return [...(view.viewer.permissions ?? [])].sort().join(",");
};

export const authorityOf = (space: string): string | null => {
	try {
		return parseSpaceRef(space).authority;
	} catch {
		return null;
	}
};

export class Subscriptions {
	private readonly communities: CommunityViews;

	constructor(
		private readonly ctx: AppContext,
		private readonly topics: TopicIndex<Connection>,
		private readonly connections: ReadonlySet<Connection>,
	) {
		this.communities = new CommunityViews(ctx, new ActorViews(ctx));
	}

	async apply(
		connection: Connection,
		frame: { communities?: string[]; channels?: string[] },
		mode: "subscribe" | "unsubscribe",
	): Promise<void> {
		const topics: Topic[] = [];
		const communities: string[] = [];
		const channels: string[] = [];

		if (mode === "unsubscribe") {
			for (const community of frame.communities ?? []) {
				topics.push(communityTopic(community));
				communities.push(community);

				const granted = connection.grants.get(community) ?? new Set<string>();

				connection.grants.delete(community);

				for (const space of granted) {
					if (!this.isWanted(connection, space)) topics.push(channelTopic(space));
				}
			}

			for (const channel of frame.channels ?? []) {
				connection.holds.delete(channel);

				if (this.isWanted(connection, channel)) continue;

				topics.push(channelTopic(channel));
				channels.push(channel);
			}

			this.topics.unsubscribe(connection, topics);
			this.dropIdleBridgeTopics(connection);
		} else {
			for (const community of frame.communities ?? []) {
				const authz = await this.ctx.loader.authz(community, connection.did);

				if (!authz.member && !authz.isOwner) continue;

				topics.push(communityTopic(community));
				communities.push(community);

				const views = await this.communities.channels(community, authz);
				const readable = views.map((view) => view.space as string);

				this.rememberAccess(connection, views);

				const previous = connection.grants.get(community) ?? new Set<string>();

				connection.grants.set(community, new Set(readable));

				const dropped = [...previous].filter((space) => !this.isWanted(connection, space));

				if (dropped.length > 0) this.topics.unsubscribe(connection, dropped.map(channelTopic));

				for (const space of readable) {
					topics.push(channelTopic(space));
					channels.push(space);
				}
			}

			for (const channel of frame.channels ?? []) {
				const access = await this.spaceAccess(connection.did, channel);

				if (!access) continue;

				connection.holds.add(channel);
				topics.push(channelTopic(channel));
				channels.push(channel);

				const community = authorityOf(channel);

				if (access === "bridge" && community) topics.push(bridgeTopic(community));
			}

			this.topics.subscribe(connection, topics);
		}

		this.confirmSubscription(connection);
	}

	private isWanted(connection: Connection, space: string): boolean {
		if (connection.holds.has(space)) return true;

		const community = authorityOf(space);

		return community !== null && (connection.grants.get(community)?.has(space) ?? false);
	}

	private release(connection: Connection, spaces: readonly string[]): void {
		for (const space of spaces) {
			connection.holds.delete(space);

			const community = authorityOf(space);

			if (community) connection.grants.get(community)?.delete(space);
		}

		this.topics.unsubscribe(connection, spaces.map(channelTopic));
	}

	async mayRead(did: string, space: string): Promise<boolean> {
		return (await this.spaceAccess(did, space)) !== null;
	}

	private async spaceAccess(did: string, space: string): Promise<"member" | "bridge" | null> {
		const parsed = tryParseSpaceRef(space);

		if (!parsed) return null;

		const authz = await this.ctx.loader.authz(parsed.authority, did);
		const states = await this.ctx.loader.spaceStates(parsed.uri, parsed.spaceType);

		const decision = decideSpaceAccess({
			spaceType: parsed.spaceType,
			authz,
			visibility: { profileIsPublic: false },
			channel: states.channel,
			thread: states.thread,
		});

		if (decision.authorized) return "member";

		return (await this.ctx.bridges.mayRead(did, parsed.uri)) ? "bridge" : null;
	}

	private dropIdleBridgeTopics(connection: Connection): void {
		const idle = this.topics
			.topicsOf(connection)
			.filter((topic) => topic.startsWith("bridge:"))
			.filter(
				(topic) => this.channelsHeldIn(connection, topic.slice("bridge:".length)).length === 0,
			);

		if (idle.length > 0) this.topics.unsubscribe(connection, idle);
	}

	private subscribedCommunities(connection: Connection): string[] {
		return this.topics
			.topicsOf(connection)
			.filter((topic) => topic.startsWith("community:"))
			.map((topic) => topic.slice("community:".length));
	}

	private subscribedChannels(connection: Connection): string[] {
		return this.topics
			.topicsOf(connection)
			.filter((topic) => topic.startsWith("channel:"))
			.map((topic) => topic.slice("channel:".length));
	}

	private channelsHeldIn(connection: Connection, community: string): string[] {
		return this.subscribedChannels(connection).filter((space) => authorityOf(space) === community);
	}

	private threadsHeldIn(connection: Connection, community: string): string[] {
		return this.channelsHeldIn(connection, community).filter((space) =>
			isThreadSpaceType(spaceTypeOf(space) ?? ""),
		);
	}

	private confirmSubscription(connection: Connection): void {
		sendFrame(connection, {
			$type: "social.colibri.beta.sync.defs#subscribed",
			communities: this.subscribedCommunities(connection),
			channels: this.subscribedChannels(connection),
		});
	}

	private rememberAccess(connection: Connection, views: readonly ChannelView[]): void {
		for (const view of views) connection.access.set(view.space, accessSignature(view));
	}

	private async revalidateChannelsOnly(community: string): Promise<void> {
		for (const connection of [...this.connections]) {
			if (this.topics.topicsOf(connection).includes(communityTopic(community))) continue;

			const lost: string[] = [];

			for (const space of this.channelsHeldIn(connection, community)) {
				if (!(await this.mayRead(connection.did, space))) lost.push(space);
			}

			if (lost.length === 0) continue;

			for (const space of lost) sendFrame(connection, channelEvent("delete", community, space));

			this.release(connection, lost);
			this.dropIdleBridgeTopics(connection);
			this.confirmSubscription(connection);
		}
	}

	async revalidate(community: string): Promise<void> {
		await this.revalidateChannelsOnly(community);

		const affected = [...this.topics.subscribersOf(communityTopic(community))];

		if (affected.length === 0) return;

		for (const connection of affected) {
			const authz = await this.ctx.loader.authz(community, connection.did);

			const views =
				authz.member || authz.isOwner ? await this.communities.channels(community, authz) : [];

			const readable = views.map((view) => view.space as string);
			const wanted = new Set(readable);
			const threads = this.threadsHeldIn(connection, community);

			const held = new Set(
				this.channelsHeldIn(connection, community).filter((space) => !threads.includes(space)),
			);

			const gained = readable.filter((space) => !held.has(space));
			const lost = [...held].filter((space) => !wanted.has(space));

			for (const space of threads) {
				if (!(await this.mayRead(connection.did, space))) lost.push(space);
			}

			connection.grants.set(community, wanted);

			for (const view of views) {
				const previous = connection.access.get(view.space);

				if (previous !== undefined && previous !== accessSignature(view)) {
					sendFrame(connection, channelEvent("update", community, view.space, view));
				}
			}

			for (const space of lost) connection.access.delete(space);

			this.rememberAccess(connection, views);

			if (gained.length === 0 && lost.length === 0) continue;

			for (const space of lost) {
				sendFrame(
					connection,
					isThreadSpaceType(spaceTypeOf(space) ?? "")
						? threadEvent("delete", community, { space })
						: channelEvent("delete", community, space),
				);
			}

			this.release(connection, lost);
			this.topics.subscribe(connection, gained.map(channelTopic));

			for (const space of gained) {
				sendFrame(connection, channelEvent("create", community, space));
			}

			this.confirmSubscription(connection);
		}
	}

	dropSpace(space: string): void {
		for (const connection of [...this.topics.subscribersOf(channelTopic(space))]) {
			this.release(connection, [space]);
			this.confirmSubscription(connection);
		}
	}

	dropCommunity(community: string): void {
		const frame = communityEvent("delete", community);
		const topic = communityTopic(community);

		for (const connection of [...this.connections]) {
			const channels = this.channelsHeldIn(connection, community);
			const held = this.topics.topicsOf(connection).includes(topic);

			if (!held && channels.length === 0) continue;

			sendFrame(connection, frame);
			connection.grants.delete(community);
			this.release(connection, channels);
			this.topics.unsubscribe(connection, [topic]);
			this.confirmSubscription(connection);
		}
	}
}
