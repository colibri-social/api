import type { RemoteAuthor, RemoteThread } from "../connector.js";
import type { AvatarSync } from "./avatars.js";
import type { BridgeCore } from "./core.js";
import { parseColibriRecordKey } from "./keys.js";
import { threadName } from "./richtext.js";
import type { Portal } from "./types.js";

export class InboundThreads {
	constructor(
		private readonly core: BridgeCore,
		private readonly avatars: AvatarSync,
	) {}

	async ensure(
		parent: Portal,
		thread: RemoteThread,
		author: RemoteAuthor,
		createdAt?: string,
	): Promise<Portal | null> {
		const core = this.core;
		const registration = core.mappingRegistration(parent);

		const known = await core.store.byRemote({
			registration,
			kind: "thread",
			remoteId: thread.id,
		});

		if (known) return core.addThread(parent, known.rkey, thread.id);

		const anchorMapping = thread.anchor
			? await core.store.byRemote({
					registration,
					kind: "message",
					remoteId: thread.anchor,
				})
			: null;

		const anchorKey = anchorMapping ? parseColibriRecordKey(anchorMapping.rkey) : null;
		const anchor = anchorKey?.channel === parent.channel ? anchorKey : null;
		const avatar = await this.avatars.avatarFor(parent, author);

		const { thread: space } = await core.options.client.createThread({
			...core.ref(parent),
			channel: parent.channel,
			name: threadName(thread.name),
			author: { id: author.id, name: author.name, ...(avatar ? { avatar } : {}) },
			...(anchor ? { anchor: { did: anchor.did, rkey: anchor.rkey } } : {}),
			remoteThread: thread.id,
			...(createdAt ? { createdAt } : {}),
		});

		await core.store.put({
			registration,
			channel: parent.channel,
			kind: "thread",
			remoteId: thread.id,
			rkey: space,
			origin: "remote",
		});

		return core.addThread(parent, space, thread.id);
	}

	async known(parent: Portal, remoteThread: string): Promise<Portal | null> {
		const mapping = await this.core.store.byRemote({
			registration: this.core.mappingRegistration(parent),
			kind: "thread",
			remoteId: remoteThread,
		});

		return mapping ? this.core.addThread(parent, mapping.rkey, remoteThread) : null;
	}

	async update(parent: Portal, id: string, name: string): Promise<void> {
		const core = this.core;

		const mapping = await core.store.byRemote({
			registration: core.mappingRegistration(parent),
			kind: "thread",
			remoteId: id,
		});

		if (mapping?.origin !== "remote") return;

		await core.options.client.updateThread({
			...core.ref(parent),
			thread: mapping.rkey,
			name: threadName(name),
		});
	}

	async delete(parent: Portal, id: string): Promise<void> {
		const core = this.core;
		const registration = core.mappingRegistration(parent);

		const mapping = await core.store.byRemote({
			registration,
			kind: "thread",
			remoteId: id,
		});

		if (!mapping) return;

		if (mapping.origin === "remote") {
			await core.options.client.deleteThread({ ...core.ref(parent), thread: mapping.rkey });
		}

		await core.store.remove({ registration, kind: "thread", rkey: mapping.rkey });
		core.dropThread(mapping.rkey, parent);
	}
}
