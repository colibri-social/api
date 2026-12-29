import type { social } from "@colibri-social/lexicons";
import type { ServiceAuthSigner } from "./auth.js";
import type { HistoryLimit, MemberStanding, RoomAccess } from "./connector.js";
import { fitAuthor, fitMessage, fitName, fitRoom, fitThread } from "./fit.js";

export type RegistrationView = social.colibri.beta.bridge.defs.RegistrationView;
export type RemoteRoom = social.colibri.beta.bridge.defs.RemoteRoom;
export type ChannelView = social.colibri.beta.community.defs.ChannelView;
export type MessageView = social.colibri.beta.channel.defs.MessageView;
export type ThreadView = social.colibri.beta.thread.defs.ThreadView;
export type Facet = social.colibri.beta.richtext.facet.Main;

export type BlobRef = {
	$type: "blob";
	ref: { $link: string };
	mimeType: string;
	size: number;
};

export type RemoteAuthorInput = {
	id: string;
	name: string;
	avatar?: BlobRef;
};

export type AttachmentInput = {
	blob: BlobRef;
	name?: string;
	alt?: string;
	spoiler?: boolean;
};

export type RegistrationRef = {
	community: string;
	registration: string;
};

export type PostMessageInput = RegistrationRef & {
	channel: string;
	author: RemoteAuthorInput;
	text: string;
	facets?: Facet[];
	parent?: { did: string; rkey: string };
	attachments?: AttachmentInput[];
	forward?: ForwardInput;
	remoteMessage?: string;
	createdAt?: string;
};

export type ForwardInput = {
	source: { space: string; did: string; rkey: string };
	createdAt: string;
	text: string;
	facets?: Facet[];
	attachments?: AttachmentInput[];
};

export type CreateThreadInput = RegistrationRef & {
	channel: string;
	name: string;
	author: RemoteAuthorInput;
	anchor?: { did: string; rkey: string };
	remoteThread?: string;
	createdAt?: string;
};

export type ThreadInput = RegistrationRef & { thread: string };

export type ImportedMessageInput = {
	author: RemoteAuthorInput;
	text: string;
	facets?: Facet[];
	parent?: { did: string; rkey: string };
	attachments?: AttachmentInput[];
	forward?: ForwardInput;
	remoteMessage: string;
	createdAt: string;
};

export type BridgedWrite = {
	rkey: string;
	avatarDropped?: boolean;
};

export type ImportResult = BridgedWrite & {
	remoteMessage: string;
};

export type ImportMessagesInput = RegistrationRef & {
	channel: string;
	messages: ImportedMessageInput[];
};

export type BackfillState = "queued" | "running" | "done" | "failed";

export type ReportBackfillInput = RegistrationRef & {
	channel: string;
	requestedAt: string;
	state: BackfillState;
	imported: number;
	from: string;
	until: string;
	reached?: string;
	failure?: RoomAccess;
	limit?: HistoryLimit;
};

export type HideMessageInput = RegistrationRef & {
	channel: string;
	subject: { did: string; rkey: string };
	reason?: string;
};

export type EditMessageInput = RegistrationRef & {
	channel: string;
	rkey: string;
	text: string;
	facets?: Facet[];
};

export type RecordInput = RegistrationRef & {
	channel: string;
	rkey: string;
};

export type AddReactionInput = RegistrationRef & {
	channel: string;
	author: RemoteAuthorInput;
	target: { did: string; rkey: string };
	emoji: string;
};

export type ListMessagesOptions = {
	cursor?: string;
	around?: string;
	reverse?: boolean;
	limit?: number;
};

export type MessagePage = {
	messages: MessageView[];
	cursor?: string;
	unavailableAuthors?: string[];
};

export type ListThreadsInput = {
	community: string;
	channel: string;
	cursor?: string;
	limit?: number;
};

export type ThreadPage = {
	threads: ThreadView[];
	cursor?: string;
};

export type GetMemberInput = RegistrationRef & {
	did: string;
	channel?: string;
};

export class ColibriRequestError extends Error {
	constructor(
		readonly status: number,
		readonly error: string,
		message: string,
		readonly retryAfterSeconds: number | null,
	) {
		super(message);
		this.name = "ColibriRequestError";
	}
}

export const isRetryable = (error: unknown): error is ColibriRequestError => {
	return error instanceof ColibriRequestError && (error.status === 429 || error.status >= 500);
};

export const isUnreachable = (error: unknown): boolean => {
	return error instanceof ColibriRequestError && error.error === "Unreachable";
};

export type WriteMode = "normal" | "queued" | "readOnly";

export const READ_ONLY_WAIT_MS = 5 * 60_000;

export const READ_ONLY_RETRY_MS = 30_000;

export type ColibriClientOptions = {
	appviewUrl: string;
	appviewDid: string;
	signer: ServiceAuthSigner;
	fetch?: typeof fetch;
	readOnlyWaitMs?: number;
	readOnlyRetryMs?: number;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
};

export const retryAfterSecondsOf = (headers: Headers, now: number): number | null => {
	const retryAfter = Number(headers.get("retry-after"));

	if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter;

	const reset = Number(headers.get("ratelimit-reset"));

	if (!Number.isFinite(reset) || reset <= 0) return null;

	const seconds = reset > 1e9 ? Math.ceil(reset - now / 1000) : reset;

	return seconds > 0 ? seconds : null;
};

const communityOf = (input: unknown): string | undefined => {
	if (typeof input !== "object" || input === null || !("community" in input)) return undefined;

	return typeof input.community === "string" ? input.community : undefined;
};

export const resolveAppviewDid = async (
	appviewUrl: string,
	fetcher: typeof fetch = fetch,
): Promise<string> => {
	const response = await fetcher(new URL("/.well-known/did.json", appviewUrl));

	if (!response.ok) {
		throw new Error(`could not read the AppView's DID document (${response.status})`);
	}

	const document = (await response.json()) as { id?: unknown };

	if (typeof document.id !== "string") throw new Error("the AppView's DID document has no id");

	return document.id;
};

export class ColibriClient {
	private readonly fetcher: typeof fetch;
	private readonly writable = new Set<() => void>();
	private readonly pausedUntil = new Map<string, number>();
	private mode: WriteMode = "normal";

	constructor(private readonly options: ColibriClientOptions) {
		this.fetcher = options.fetch ?? fetch;
	}

	private now(): number {
		return this.options.now?.() ?? Date.now();
	}

	private sleep(ms: number): Promise<void> {
		return this.options.sleep?.(ms) ?? new Promise((resolve) => setTimeout(resolve, ms));
	}

	private async untilUnpaused(community: string | undefined): Promise<void> {
		if (!community) return;

		for (;;) {
			const until = this.pausedUntil.get(community);

			if (until === undefined) return;

			const remaining = until - this.now();

			if (remaining <= 0) {
				this.pausedUntil.delete(community);

				return;
			}

			await this.sleep(remaining);
		}
	}

	private pause(community: string | undefined, seconds: number): void {
		if (!community) return;

		const until = this.now() + seconds * 1000;

		if (until > (this.pausedUntil.get(community) ?? 0)) this.pausedUntil.set(community, until);
	}

	get appviewUrl(): string {
		return this.options.appviewUrl;
	}

	get writeMode(): WriteMode {
		return this.mode;
	}

	setWriteMode(mode: WriteMode): void {
		this.mode = mode;

		if (mode === "readOnly") {
			return;
		}

		for (const resume of [...this.writable]) resume();
	}

	private untilWritable(): Promise<void> {
		if (this.mode !== "readOnly") {
			return Promise.resolve();
		}

		return new Promise((resolve) => {
			const resume = () => {
				clearTimeout(timer);
				this.writable.delete(resume);
				resolve();
			};

			const timer = setTimeout(resume, this.options.readOnlyWaitMs ?? READ_ONLY_WAIT_MS);

			this.writable.add(resume);
		});
	}

	get appviewDid(): string {
		return this.options.appviewDid;
	}

	get did(): string {
		return this.options.signer.did;
	}

	token(lxm: string): Promise<string> {
		return this.options.signer.token(this.options.appviewDid, lxm);
	}

	private url(nsid: string, params?: Record<string, string | number | boolean | undefined>): URL {
		const url = new URL(`/xrpc/${nsid}`, this.options.appviewUrl);

		for (const [key, value] of Object.entries(params ?? {})) {
			if (value !== undefined) url.searchParams.set(key, String(value));
		}

		return url;
	}

	private async send<T>(nsid: string, url: URL, init: RequestInit, community?: string): Promise<T> {
		await this.untilUnpaused(community);

		const authorization = `Bearer ${await this.token(nsid)}`;

		const response = await this.fetcher(url, {
			...init,
			headers: { ...(init.headers ?? {}), authorization },
		}).catch((error: unknown) => {
			const reason = error instanceof Error ? error.message : String(error);

			throw new ColibriRequestError(
				503,
				"Unreachable",
				`${nsid} could not reach the AppView: ${reason}`,
				null,
			);
		});

		const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;

		if (!response.ok) {
			const retryAfter = retryAfterSecondsOf(response.headers, this.now());

			if (response.status === 429 && retryAfter) this.pause(community, retryAfter);

			throw new ColibriRequestError(
				response.status,
				typeof body.error === "string" ? body.error : "RequestFailed",
				typeof body.message === "string" ? body.message : `${nsid} failed with ${response.status}`,
				retryAfter,
			);
		}

		return body as T;
	}

	query<T>(
		nsid: string,
		params?: Record<string, string | number | boolean | undefined>,
	): Promise<T> {
		return this.send<T>(nsid, this.url(nsid, params), { method: "GET" });
	}

	async procedure<T>(
		nsid: string,
		input: unknown,
		options: { heldByRateLimit?: boolean } = {},
	): Promise<T> {
		const community = options.heldByRateLimit === false ? undefined : communityOf(input);

		const post = async () => {
			await this.untilWritable();

			return this.send<T>(
				nsid,
				this.url(nsid),
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(input),
				},
				community,
			);
		};

		try {
			return await post();
		} catch (error) {
			if (!(error instanceof ColibriRequestError) || error.error !== "ReadOnly") {
				throw error;
			}

			const delayMs = error.retryAfterSeconds
				? error.retryAfterSeconds * 1_000
				: (this.options.readOnlyRetryMs ?? READ_ONLY_RETRY_MS);

			await new Promise((resolve) => setTimeout(resolve, delayMs));

			return post();
		}
	}

	async getConfiguration(): Promise<RegistrationView[]> {
		const { registrations } = await this.query<{ registrations: RegistrationView[] }>(
			"social.colibri.beta.bridge.getConfiguration",
		);

		return registrations;
	}

	createPairing(input: {
		platform: string;
		remoteSpace: string;
		remoteSpaceName: string;
	}): Promise<{ code: string; expiresAt: string }> {
		return this.procedure("social.colibri.beta.bridge.createPairing", {
			...input,
			remoteSpaceName: fitName(input.remoteSpaceName),
		});
	}

	async putRemoteRooms(ref: RegistrationRef, rooms: RemoteRoom[]): Promise<void> {
		await this.procedure(
			"social.colibri.beta.bridge.putRemoteRooms",
			{ ...ref, rooms: rooms.map(fitRoom) },
			{ heldByRateLimit: false },
		);
	}

	async listChannels(ref: RegistrationRef): Promise<ChannelView[]> {
		const { channels } = await this.query<{ channels: ChannelView[] }>(
			"social.colibri.beta.bridge.listChannels",
			{ ...ref },
		);

		return channels;
	}

	async uploadBlob(ref: RegistrationRef, bytes: Uint8Array, mimeType: string): Promise<BlobRef> {
		const { blob } = await this.send<{ blob: BlobRef }>(
			"social.colibri.beta.bridge.uploadBlob",
			this.url("social.colibri.beta.bridge.uploadBlob", { ...ref }),
			{ method: "POST", headers: { "content-type": mimeType }, body: bytes },
			ref.community,
		);

		return blob;
	}

	postMessage(input: PostMessageInput): Promise<BridgedWrite> {
		return this.procedure("social.colibri.beta.bridge.postMessage", fitMessage(input));
	}

	async editMessage(input: EditMessageInput): Promise<void> {
		await this.procedure("social.colibri.beta.bridge.editMessage", input);
	}

	async deleteMessage(input: RecordInput): Promise<void> {
		await this.procedure("social.colibri.beta.bridge.deleteMessage", input);
	}

	addReaction(input: AddReactionInput): Promise<{ rkey: string }> {
		return this.procedure("social.colibri.beta.bridge.addReaction", {
			...input,
			author: fitAuthor(input.author),
		});
	}

	async removeReaction(input: RecordInput): Promise<void> {
		await this.procedure("social.colibri.beta.bridge.removeReaction", input);
	}

	createThread(input: CreateThreadInput): Promise<{ thread: string }> {
		return this.procedure("social.colibri.beta.bridge.createThread", fitThread(input));
	}

	async updateThread(input: ThreadInput & { name: string }): Promise<void> {
		await this.procedure("social.colibri.beta.bridge.updateThread", {
			...input,
			name: fitName(input.name),
		});
	}

	async deleteThread(input: ThreadInput): Promise<void> {
		await this.procedure("social.colibri.beta.bridge.deleteThread", input);
	}

	async hideMessage(input: HideMessageInput): Promise<void> {
		await this.procedure("social.colibri.beta.bridge.hideMessage", input);
	}

	async importMessages(input: ImportMessagesInput): Promise<ImportResult[]> {
		const { results } = await this.procedure<{ results: ImportResult[] }>(
			"social.colibri.beta.bridge.importMessages",
			{
				...input,
				messages: input.messages.map(fitMessage),
			},
		);

		return results;
	}

	async reportBackfill(input: ReportBackfillInput): Promise<void> {
		await this.procedure("social.colibri.beta.bridge.reportBackfill", input, {
			heldByRateLimit: false,
		});
	}

	async leave(ref: RegistrationRef): Promise<void> {
		await this.procedure("social.colibri.beta.bridge.leave", ref);
	}

	async replaceAvatar(
		ref: RegistrationRef & { remoteId: string; avatar?: BlobRef },
	): Promise<number> {
		const { updated } = await this.procedure<{ updated: number }>(
			"social.colibri.beta.bridge.replaceAvatar",
			ref,
		);

		return updated;
	}

	async listMessages(channel: string, options: ListMessagesOptions = {}): Promise<MessagePage> {
		const { messages, cursor, unavailableAuthors } = await this.query<MessagePage>(
			"social.colibri.beta.channel.listMessages",
			{
				channel,
				limit: options.limit ?? 50,
				cursor: options.cursor,
				around: options.around,
				reverse: options.reverse,
			},
		);

		return {
			messages,
			...(cursor ? { cursor } : {}),
			...(unavailableAuthors?.length ? { unavailableAuthors } : {}),
		};
	}

	async listThreads(input: ListThreadsInput): Promise<ThreadPage> {
		const { threads, cursor } = await this.query<ThreadPage>(
			"social.colibri.beta.thread.listThreads",
			{ ...input },
		);

		return { threads, ...(cursor ? { cursor } : {}) };
	}

	async getMember(input: GetMemberInput): Promise<MemberStanding> {
		const standing = await this.query<MemberStanding>("social.colibri.beta.bridge.getMember", {
			...input,
		});

		return {
			did: standing.did,
			member: standing.member,
			owner: standing.owner,
			roles: standing.roles.map(({ rkey, name, position }) => ({ rkey, name, position })),
			permissions: standing.permissions,
		};
	}

	async fetchBytes(url: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
		const response = await this.fetcher(url);

		if (!response.ok) throw new Error(`could not fetch ${url} (${response.status})`);

		return {
			bytes: new Uint8Array(await response.arrayBuffer()),
			mimeType: response.headers.get("content-type") ?? "application/octet-stream",
		};
	}
}
