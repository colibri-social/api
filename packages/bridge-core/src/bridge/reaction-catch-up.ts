import type { MessageView } from "../client.js";
import type { ServerFrame } from "../events.js";
import type { BridgeCore } from "./core.js";
import { colibriRecordKey } from "./keys.js";
import type { Outbound } from "./outbound.js";
import type { Portal } from "./types.js";

type ReactionSource = { portal: Portal; message: MessageView; partial: boolean };

type Reactor = {
	actor: string;
	bridged?: { registration?: string; remoteId: string };
};

const reactorKey = ({ actor, bridged }: Reactor): string => {
	return bridged ? `${actor} ${bridged.remoteId}` : actor;
};

const parseReactor = (key: string): Reactor => {
	const separator = key.indexOf(" ");

	if (separator === -1) return { actor: key };

	return {
		actor: key.slice(0, separator),
		bridged: { remoteId: key.slice(separator + 1) },
	};
};

export const catchUpReactions = async (
	core: BridgeCore,
	outbound: Outbound,
	{ portal, message, partial }: ReactionSource,
): Promise<void> => {
	const registration = core.mappingRegistration(portal);
	const target = { did: message.author.did, rkey: message.rkey };

	const mapping = await core.store.byColibri({
		registration,
		kind: "message",
		rkey: colibriRecordKey({ channel: portal.channel, ...target }),
	});

	if (!mapping) return;

	const stored = await core.store.reactions(`${registration} ${mapping.remoteId}`);
	const known = new Set(stored.map(({ emoji, reactor }) => `${emoji} ${reactor}`));
	const current = new Set<string>();
	const truncated = new Set<string>();

	const relay = async (event: "create" | "delete", emoji: string, reactor: Reactor) => {
		const frame: ServerFrame = {
			$type: "social.colibri.beta.sync.defs#reactionEvent",
			event,
			channel: portal.channel,
			target,
			emoji,
			...reactor,
		};

		core.metrics.count("caughtUp", { kind: "reaction" });

		await core.guard(portal, `colibri.reaction.${event}`, () => outbound.reaction(portal, frame));
	};

	for (const reaction of message.reactions ?? []) {
		const bridgedReactors = reaction.bridgedReactors ?? [];

		const reactors: Reactor[] = [
			...reaction.reactors.map((actor) => ({ actor })),
			...bridgedReactors
				.filter((reactor) => reactor.registration !== portal.registration)
				.map(({ registration: source, remoteId }) => ({
					actor: portal.community,
					bridged: { registration: source, remoteId },
				})),
		];

		if (reaction.reactors.length + bridgedReactors.length < reaction.count) {
			truncated.add(reaction.emoji);
		}

		for (const reactor of reactors) {
			const key = `${reaction.emoji} ${reactorKey(reactor)}`;

			current.add(key);

			if (!known.has(key)) await relay("create", reaction.emoji, reactor);
		}
	}

	if (partial) return;

	for (const { emoji, reactor } of stored) {
		if (truncated.has(emoji) || current.has(`${emoji} ${reactor}`)) continue;

		await relay("delete", emoji, parseReactor(reactor));
	}
};
