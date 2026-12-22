import type { BlobRef } from "../writes.js";
import type { BridgesCore } from "./core.js";
import {
	type AvatarReplaced,
	type AvatarReplacement,
	BridgeError,
	type RegistrationKey,
} from "./types.js";

export class BridgeAvatars {
	constructor(private readonly core: BridgesCore) {}

	async replaceAvatar(bridge: string, input: AvatarReplacement): Promise<AvatarReplaced> {
		await this.core.held(bridge, input);

		return { messages: [], threads: [] };
	}

	async uploadBlob(
		bridge: string,
		key: RegistrationKey,
		bytes: Uint8Array,
		mimeType: string,
	): Promise<BlobRef> {
		await this.core.writable(bridge, key);

		const wait = this.core.blobBuckets.take(`blob ${key.community}`, this.core.now().getTime());

		if (wait > 0) {
			throw new BridgeError("rateLimited", "the bridge is uploading files too quickly", wait);
		}

		return this.core.deps.writer.uploadBlob(key.community, bytes, mimeType);
	}
}
