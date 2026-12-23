import { Subscription } from "@atproto/xrpc-server";
import type { IdentityResolver } from "@colibri-social/identity";
import type { Logger } from "../logger.js";
import { BLOCKED_PDS_LABEL, createLabelReader, type LabelReader } from "./labels.js";
import type { BlockedHostStore } from "./store.js";

const SUBSCRIBE = "com.atproto.label.subscribeLabels";
const QUERY = "com.atproto.label.queryLabels";
const LABELER_FRAGMENT = "atproto_labeler";
const SNAPSHOT_PAGE = 250;
const SNAPSHOT_TIMEOUT_MS = 30_000;
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 5 * 60_000;
const EVENTS_PER_CURSOR_SAVE = 200;

type LabelsMessage = { seq: number; labels: unknown[] };

type LabelPage = { cursor?: string; labels: Array<Record<string, unknown>> };

export type LabelerStreamOptions = {
	labeler: string;
	identity: Pick<IdentityResolver, "labelKeyFor" | "serviceEndpointFor">;
	store: Pick<BlockedHostStore, "cursor" | "apply" | "replace">;
	isProtected: (host: string) => boolean;
	log: Pick<Logger, "info" | "warn" | "error">;
	onChanged: () => void;
	fetch?: typeof globalThis.fetch;
	retryMinMs?: number;
};

const labelsMessage = (body: unknown): LabelsMessage | undefined => {
	const message = body as Partial<LabelsMessage & { $type: string }> | undefined;

	if (message?.$type !== `${SUBSCRIBE}#labels`) return undefined;
	if (typeof message.seq !== "number" || !Array.isArray(message.labels)) return undefined;

	return { seq: message.seq, labels: message.labels };
};

const withSignatureBytes = (label: Record<string, unknown>): Record<string, unknown> => {
	const encoded = (label.sig as { $bytes?: unknown } | undefined)?.$bytes;

	if (typeof encoded !== "string") return label;

	return { ...label, sig: new Uint8Array(Buffer.from(encoded, "base64")) };
};

const isFutureCursor = (error: unknown): boolean => {
	return (error as { error?: unknown } | null)?.error === "FutureCursor";
};

export class LabelerStream {
	private readonly reader: LabelReader;
	private running: AbortController | null = null;
	private finished: Promise<void> = Promise.resolve();
	private cursor: number | null = null;
	private savedCursor: number | null = null;
	private failures = 0;

	constructor(private readonly options: LabelerStreamOptions) {
		this.reader = createLabelReader(options);
	}

	start(): void {
		if (this.running) return;

		this.running = new AbortController();
		this.finished = this.run(this.running.signal);
	}

	async stop(): Promise<void> {
		this.running?.abort();
		this.running = null;
		await this.finished;
	}

	private async run(signal: AbortSignal): Promise<void> {
		while (!signal.aborted) {
			try {
				await this.follow(signal);
			} catch (error) {
				if (signal.aborted) break;

				if (isFutureCursor(error)) {
					this.options.log.warn({ cursor: this.cursor }, "blocklist.cursorReset");
					await this.snapshot(signal).catch((cause: unknown) => this.reportFailure(cause));
				} else {
					this.reportFailure(error);
				}
			}

			await this.pause(signal);
		}

		await this.saveCursor().catch((error: unknown) => this.reportFailure(error));
	}

	private reportFailure(error: unknown): void {
		this.failures += 1;
		this.options.log.warn({ err: error, failures: this.failures }, "blocklist.streamFailed");
	}

	private pause(signal: AbortSignal): Promise<void> {
		const base = this.options.retryMinMs ?? RETRY_MIN_MS;
		const delay = Math.min(RETRY_MAX_MS, base * 2 ** Math.min(this.failures, 10));

		return new Promise((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				signal.removeEventListener("abort", finish);
				resolve();
			};

			const timer = setTimeout(finish, delay);

			timer.unref();

			if (signal.aborted) finish();
			else signal.addEventListener("abort", finish);
		});
	}

	private async endpoint(): Promise<string> {
		const { identity, labeler } = this.options;
		const endpoint = await identity.serviceEndpointFor(labeler, LABELER_FRAGMENT);

		if (!endpoint) throw new Error(`${labeler} publishes no #${LABELER_FRAGMENT} service`);

		return endpoint.replace(/\/$/, "");
	}

	private async follow(signal: AbortSignal): Promise<void> {
		const { store, labeler, log } = this.options;

		if (this.cursor === null) {
			this.cursor = await store.cursor(labeler);
			this.savedCursor = this.cursor;
		}

		if (this.cursor === null) await this.snapshot(signal);

		const endpoint = await this.endpoint();

		const subscription = new Subscription<LabelsMessage>({
			service: endpoint.replace(/^http/, "ws"),
			method: SUBSCRIBE,
			signal,
			getParams: () => ({ cursor: this.cursor ?? 0 }),
			validate: labelsMessage,
			onReconnectError: (error) => log.warn({ err: error }, "blocklist.reconnecting"),
		});

		log.info({ endpoint, cursor: this.cursor }, "blocklist.following");

		for await (const message of subscription) {
			await this.receive(message);
			this.failures = 0;
		}
	}

	private async receive({ seq, labels }: LabelsMessage): Promise<void> {
		const { store, labeler, onChanged } = this.options;
		const changes = await this.reader.read(labels);

		if (changes.length > 0) {
			await store.apply(labeler, changes, seq);
			this.cursor = seq;
			this.savedCursor = seq;
			onChanged();

			return;
		}

		this.cursor = seq;

		if (seq - (this.savedCursor ?? 0) >= EVENTS_PER_CURSOR_SAVE) await this.saveCursor();
	}

	private async saveCursor(): Promise<void> {
		if (this.cursor === null || this.cursor === this.savedCursor) return;

		await this.options.store.apply(this.options.labeler, [], this.cursor);
		this.savedCursor = this.cursor;
	}

	private async page(
		endpoint: string,
		cursor: string | undefined,
		signal: AbortSignal,
	): Promise<LabelPage> {
		const url = new URL(`/xrpc/${QUERY}`, endpoint);

		url.searchParams.set("uriPatterns", "https://*");
		url.searchParams.set("sources", this.options.labeler);
		url.searchParams.set("limit", String(SNAPSHOT_PAGE));

		if (cursor) url.searchParams.set("cursor", cursor);

		const response = await (this.options.fetch ?? globalThis.fetch)(url, {
			signal: AbortSignal.any([signal, AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS)]),
		});

		if (!response.ok) throw new Error(`the labeler answered ${QUERY} with ${response.status}`);

		return (await response.json()) as LabelPage;
	}

	private async snapshot(signal: AbortSignal): Promise<void> {
		const { store, labeler, log, onChanged } = this.options;
		const endpoint = await this.endpoint();
		const found: unknown[] = [];
		let cursor: string | undefined;

		while (true) {
			const page = await this.page(endpoint, cursor, signal);

			for (const label of page.labels) {
				if (label.val === BLOCKED_PDS_LABEL) found.push(withSignatureBytes(label));
			}

			if (page.labels.length === 0 || !page.cursor || page.cursor === cursor) break;

			cursor = page.cursor;
		}

		const labels = await this.reader.read(found);
		const position = Number(cursor ?? 0) || 0;

		await store.replace(labeler, labels, position);
		this.cursor = position;
		this.savedCursor = position;
		log.info({ hosts: labels.filter((label) => label.blocked).length }, "blocklist.loaded");
		onChanged();
	}
}
