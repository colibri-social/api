import type { DidString } from "@atproto/syntax";
import { XrpcError } from "./errors.js";
import type { SpaceKey } from "./space-key.js";

export type Auth = (
	| { kind: "none" }
	| { kind: "bearer"; token: string }
	| { kind: "basic"; user: string; password: string }
	| { kind: "fetch"; fetch: typeof globalThis.fetch }
	| { kind: "spaceCredential"; credential: string; key: SpaceKey; audience: DidString }
) & { headers?: Record<string, string> };

export type QueryParams = Record<
	string,
	string | number | boolean | undefined | null | Array<string | number>
>;

type Payload =
	| { kind: "json"; value: unknown }
	| { kind: "bytes"; bytes: Uint8Array; mimeType: string };

export type XrpcClientOptions = {
	service: string;
	fetch?: typeof globalThis.fetch;
	timeoutMs?: number;
	idleTimeoutMs?: number;
	userAgent?: string;
};

const encodeParams = (params: QueryParams): string => {
	const search = new URLSearchParams();

	for (const [key, value] of Object.entries(params)) {
		if (value === undefined || value === null) continue;

		if (Array.isArray(value)) {
			for (const entry of value) search.append(key, String(entry));

			continue;
		}

		search.append(key, String(value));
	}

	return search.toString();
};

export const retryAfterOf = (headers: Headers, now = Date.now()): number | null => {
	const retryAfter = Number(headers.get("retry-after"));

	if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.ceil(retryAfter);

	const reset = Number(headers.get("ratelimit-reset"));

	if (!Number.isFinite(reset) || reset <= 0) return null;

	const seconds = reset > 1e9 ? reset - now / 1000 : reset;

	return seconds > 0 ? Math.ceil(seconds) : null;
};

const parseFailure = async (response: Response, method: string): Promise<XrpcError> => {
	const body = await response.text().catch(() => "");
	let code = response.status === 401 ? "AuthRequired" : "UpstreamFailure";
	let message = body || response.statusText;

	try {
		const parsed = JSON.parse(body) as { error?: string; message?: string };

		if (parsed.error) code = parsed.error;
		if (parsed.message) message = parsed.message;
	} catch {}

	const retryAfter = response.status === 429 ? retryAfterOf(response.headers) : null;

	return new XrpcError(response.status, code, message, method, retryAfter);
};

const bodyOf = (payload: Payload | undefined): RequestInit["body"] => {
	if (payload?.kind === "json") return JSON.stringify(payload.value);
	if (payload?.kind === "bytes") return payload.bytes;

	return undefined;
};

const idleTimeoutError = (method: string) => {
	return new XrpcError(504, "UpstreamTimeout", "the upstream body stalled", method);
};

const answerTimeoutError = (method: string) => {
	return new XrpcError(504, "UpstreamTimeout", "the upstream did not answer in time", method);
};

const isTimeout = (error: unknown): boolean => {
	return error instanceof Error && error.name === "TimeoutError";
};

const withIdleTimeout = (
	body: ReadableStream<Uint8Array>,
	controller: AbortController,
	idleMs: number,
	method: string,
): ReadableStream<Uint8Array> => {
	const reader = body.getReader();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stalled = false;

	const stop = () => {
		if (timer) clearTimeout(timer);

		timer = undefined;
	};

	return new ReadableStream<Uint8Array>({
		async pull(out) {
			timer = setTimeout(() => {
				stalled = true;
				controller.abort(idleTimeoutError(method));
				void reader.cancel().catch(() => undefined);
			}, idleMs);

			try {
				const { done, value } = await reader.read();

				stop();

				if (stalled) out.error(idleTimeoutError(method));
				else if (done) out.close();
				else out.enqueue(value);
			} catch (error) {
				stop();
				out.error(stalled ? idleTimeoutError(method) : error);
			}
		},
		async cancel(reason) {
			stop();
			await reader.cancel(reason).catch(() => undefined);
		},
	});
};

const setAll = (headers: Headers, values: Record<string, string>): void => {
	for (const [name, value] of Object.entries(values)) headers.set(name, value);
};

export class XrpcClient {
	private readonly fetchImpl: typeof globalThis.fetch;
	private readonly timeoutMs: number;
	private readonly idleTimeoutMs: number;

	constructor(private readonly options: XrpcClientOptions) {
		this.fetchImpl = options.fetch ?? globalThis.fetch;
		this.timeoutMs = options.timeoutMs ?? 30_000;
		this.idleTimeoutMs = options.idleTimeoutMs ?? 30_000;
	}

	get service(): string {
		return this.options.service;
	}

	async query<T>(
		nsid: string,
		params: QueryParams = {},
		auth: Auth = { kind: "none" },
	): Promise<T> {
		return (await this.queryWithHeaders<T>(nsid, params, auth)).body;
	}

	async queryWithHeaders<T>(
		nsid: string,
		params: QueryParams = {},
		auth: Auth = { kind: "none" },
		extraHeaders: Record<string, string> = {},
	): Promise<{ body: T; headers: Headers }> {
		const response = await this.send(nsid, "GET", params, undefined, auth, extraHeaders);

		return { body: (await response.json()) as T, headers: response.headers };
	}

	async procedure<T>(
		nsid: string,
		body: unknown = undefined,
		auth: Auth = { kind: "none" },
	): Promise<T> {
		const payload: Payload | undefined =
			body === undefined ? undefined : { kind: "json", value: body };

		return this.readAnswer<T>(await this.send(nsid, "POST", {}, payload, auth));
	}

	async upload<T>(
		nsid: string,
		bytes: Uint8Array,
		mimeType: string,
		auth: Auth = { kind: "none" },
	): Promise<T> {
		const payload: Payload = { kind: "bytes", bytes, mimeType };

		return this.readAnswer<T>(await this.send(nsid, "POST", {}, payload, auth));
	}

	async stream(
		nsid: string,
		params: QueryParams = {},
		auth: Auth = { kind: "none" },
		extraHeaders: Record<string, string> = {},
	): Promise<Response> {
		const controller = new AbortController();

		const headersTimer = setTimeout(
			() => controller.abort(new DOMException("headers timed out", "TimeoutError")),
			this.timeoutMs,
		);

		let response: Response;

		try {
			response = await this.send(
				nsid,
				"GET",
				params,
				undefined,
				auth,
				extraHeaders,
				controller.signal,
			);
		} finally {
			clearTimeout(headersTimer);
		}

		if (!response.body) return response;

		return new Response(withIdleTimeout(response.body, controller, this.idleTimeoutMs, nsid), {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		});
	}

	private async readAnswer<T>(response: Response): Promise<T> {
		if (response.status === 204) return undefined as T;

		const text = await response.text();

		return (text ? JSON.parse(text) : undefined) as T;
	}

	private urlFor(nsid: string, params: QueryParams): string {
		const query = encodeParams(params);

		return `${this.options.service.replace(/\/$/, "")}/xrpc/${nsid}${query ? `?${query}` : ""}`;
	}

	private async headersFor(auth: Auth): Promise<Headers> {
		const headers = new Headers({ accept: "application/json" });

		if (this.options.userAgent) headers.set("user-agent", this.options.userAgent);

		switch (auth.kind) {
			case "none":
			case "fetch":
				break;
			case "bearer":
				headers.set("authorization", `Bearer ${auth.token}`);

				break;
			case "basic":
				headers.set(
					"authorization",
					`Basic ${Buffer.from(`${auth.user}:${auth.password}`).toString("base64")}`,
				);

				break;
			case "spaceCredential":
				setAll(
					headers,
					await auth.key.headers({
						authorization: `Atproto-Space-Credential ${auth.credential}`,
						audience: auth.audience,
					}),
				);

				break;
		}

		if (auth.headers) setAll(headers, auth.headers);

		return headers;
	}

	private async send(
		nsid: string,
		method: "GET" | "POST",
		params: QueryParams,
		payload: Payload | undefined,
		auth: Auth,
		extraHeaders: Record<string, string> = {},
		signal: AbortSignal = AbortSignal.timeout(this.timeoutMs),
	): Promise<Response> {
		const url = this.urlFor(nsid, params);

		const attempt = async (): Promise<Response> => {
			const headers = await this.headersFor(auth);

			setAll(headers, extraHeaders);

			if (payload?.kind === "json") headers.set("content-type", "application/json");
			if (payload?.kind === "bytes") headers.set("content-type", payload.mimeType);

			const fetchImpl = auth.kind === "fetch" ? auth.fetch : this.fetchImpl;

			return fetchImpl(url, {
				method,
				headers,
				body: bodyOf(payload),
				signal,
			});
		};

		let response: Response;

		try {
			response = await attempt();
		} catch (error) {
			if (isTimeout(error)) throw answerTimeoutError(nsid);

			throw error;
		}

		if (!response.ok) throw await parseFailure(response, nsid);

		return response;
	}
}
