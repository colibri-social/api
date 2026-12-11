import { type BlobRef, ColibriRequestError, type RegistrationRef } from "../client.js";
import type { RemoteAuthor } from "../connector.js";
import type { BridgeCore } from "./core.js";

type UploadedAvatar = { url: string; blob: BlobRef };

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

const failedWith = (error: unknown, code: string): boolean => {
	return error instanceof ColibriRequestError && error.error === code;
};

export class AvatarSync {
	private readonly latest = new Map<string, number>();
	private replacements = 0;

	constructor(private readonly core: BridgeCore) {}

	async avatarFor(owner: RegistrationRef, author: RemoteAuthor): Promise<BlobRef | undefined> {
		const core = this.core;
		const store = core.store;
		const registration = core.mappingRegistration(owner);
		const cached = await store.avatar(registration, author.id);

		if (cached && cached.url === author.avatarUrl && cached.blob.size <= MAX_AVATAR_BYTES) {
			return cached.blob;
		}

		if (!author.avatarUrl) {
			if (cached) {
				await store.removeAvatar(registration, author.id);
				this.replaceAvatar(owner, author.id);
			}

			return undefined;
		}

		try {
			const blob = await this.upload(owner, author.id, author.avatarUrl);

			if (!blob) {
				if (cached) {
					await store.removeAvatar(registration, author.id);
					this.replaceAvatar(owner, author.id);
				}

				return undefined;
			}

			await store.putAvatar(registration, author.id, { url: author.avatarUrl, blob });

			if (cached) this.replaceAvatar(owner, author.id, { url: author.avatarUrl, blob });

			return blob;
		} catch (error) {
			core.log.debug({ error: String(error) }, "bridge.avatar.failed");

			return undefined;
		}
	}

	async forgetAvatar(owner: RegistrationRef, remoteId: string): Promise<void> {
		const registration = this.core.mappingRegistration(owner);

		await this.core.store.removeAvatar(registration, remoteId);
		this.core.log.debug({ registration, remoteId }, "bridge.avatar.dropped");
	}

	private async upload(
		owner: RegistrationRef,
		remoteId: string,
		url: string,
	): Promise<BlobRef | undefined> {
		const core = this.core;
		const { bytes, mimeType } = await core.options.client.fetchBytes(url);

		if (bytes.byteLength > MAX_AVATAR_BYTES) {
			core.log.debug(
				{
					registration: core.mappingRegistration(owner),
					remoteId,
					size: bytes.byteLength,
				},
				"bridge.avatar.tooLarge",
			);

			return undefined;
		}

		return core.retrying(() => {
			return core.options.client.uploadBlob(core.ref(owner), bytes, mimeType);
		});
	}

	private replaceAvatar(owner: RegistrationRef, remoteId: string, avatar?: UploadedAvatar): void {
		const core = this.core;
		const registration = core.mappingRegistration(owner);
		const key = `${registration} ${remoteId}`;
		const version = ++this.replacements;

		this.latest.set(key, version);

		void core.queues.run(`${registration} avatars`, async () => {
			if (this.latest.get(key) !== version) return;

			try {
				if (!core.holds(registration)) return;

				const updated = await this.send(owner, remoteId, avatar);

				core.log.debug({ registration, remoteId, updated }, "bridge.avatar.replaced");
			} catch (error) {
				if (failedWith(error, "RegistrationNotFound")) {
					core.log.debug({ registration, remoteId }, "bridge.avatar.registrationGone");

					return;
				}

				if (failedWith(error, "BlobNotFound")) {
					await core.store.removeAvatar(registration, remoteId);
				}

				core.log.warn(
					{ registration, remoteId, error: String(error) },
					"bridge.avatar.replaceFailed",
				);
			} finally {
				if (this.latest.get(key) === version) this.latest.delete(key);
			}
		});
	}

	private async send(
		owner: RegistrationRef,
		remoteId: string,
		avatar?: UploadedAvatar,
	): Promise<number> {
		const core = this.core;

		const call = (blob?: BlobRef) => {
			return core.retrying(() =>
				core.options.client.replaceAvatar({
					...core.ref(owner),
					remoteId,
					...(blob ? { avatar: blob } : {}),
				}),
			);
		};

		try {
			return await call(avatar?.blob);
		} catch (error) {
			if (!avatar || !failedWith(error, "BlobNotFound")) throw error;

			const blob = await this.upload(owner, remoteId, avatar.url);

			if (!blob) throw error;

			await core.store.putAvatar(core.mappingRegistration(owner), remoteId, {
				url: avatar.url,
				blob,
			});

			return call(blob);
		}
	}
}
