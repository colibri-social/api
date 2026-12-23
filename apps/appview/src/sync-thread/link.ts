import type { Logger } from "../logger.js";

type Handler = (...args: never[]) => unknown;

type Handlers = Record<string, Handler>;

type LinkMessage =
	| { t: "send"; name: string; args: unknown[] }
	| { t: "request"; id: number; name: string; args: unknown[] }
	| { t: "answer"; id: number; result: unknown }
	| { t: "failure"; id: number; reason: string };

type Waiting = {
	resolve: (result: unknown) => void;
	reject: (error: Error) => void;
	timer: NodeJS.Timeout;
};

export type LinkPort = {
	postMessage(message: unknown): void;
	on(event: "message", listener: (message: LinkMessage) => void): unknown;
	off(event: "message", listener: (message: LinkMessage) => void): unknown;
};

export type ThreadLink<Remote extends Handlers> = {
	send<K extends keyof Remote & string>(name: K, ...args: Parameters<Remote[K]>): void;
	request<K extends keyof Remote & string>(
		name: K,
		args: Parameters<Remote[K]>,
		timeoutMs: number,
	): Promise<Awaited<ReturnType<Remote[K]>>>;
	close(): void;
};

const reasonOf = (error: unknown): string => {
	return error instanceof Error ? error.message : String(error);
};

export const createThreadLink = <Remote extends Handlers>(
	port: LinkPort,
	handlers: Handlers,
	log: Pick<Logger, "warn">,
): ThreadLink<Remote> => {
	const waiting = new Map<number, Waiting>();
	let nextId = 0;
	let closed = false;

	const run = async (name: string, args: unknown[]): Promise<unknown> => {
		const handler = Object.hasOwn(handlers, name) ? handlers[name] : undefined;

		if (!handler) throw new Error(`the other thread asked for the unknown call ${name}`);

		return handler(...(args as never[]));
	};

	const take = (id: number): Waiting | undefined => {
		const entry = waiting.get(id);

		if (!entry) return undefined;

		clearTimeout(entry.timer);
		waiting.delete(id);

		return entry;
	};

	const answer = async (id: number, name: string, args: unknown[]): Promise<void> => {
		try {
			const result = await run(name, args);

			if (!closed) port.postMessage({ t: "answer", id, result });
		} catch (error) {
			if (!closed) port.postMessage({ t: "failure", id, reason: reasonOf(error) });
		}
	};

	const receive = (message: LinkMessage): void => {
		switch (message.t) {
			case "send":
				void run(message.name, message.args).catch((error: unknown) =>
					log.warn({ call: message.name, err: error }, "threadLink.callFailed"),
				);

				return;
			case "request":
				void answer(message.id, message.name, message.args);

				return;
			case "answer":
				take(message.id)?.resolve(message.result);

				return;
			case "failure":
				take(message.id)?.reject(new Error(message.reason));
		}
	};

	port.on("message", receive);

	return {
		send: (name, ...args) => {
			if (closed) return;

			try {
				port.postMessage({ t: "send", name, args });
			} catch (error) {
				log.warn({ call: name, err: error }, "threadLink.sendFailed");
			}
		},
		request: (name, args, timeoutMs) => {
			return new Promise((resolve, reject) => {
				if (closed) {
					reject(new Error(`the link closed before ${name} was sent`));

					return;
				}

				nextId += 1;

				const id = nextId;

				const timer = setTimeout(() => {
					take(id)?.reject(new Error(`${name} got no answer within ${timeoutMs} ms`));
				}, timeoutMs);

				waiting.set(id, {
					resolve: resolve as (result: unknown) => void,
					reject,
					timer,
				});

				try {
					port.postMessage({ t: "request", id, name, args });
				} catch (error) {
					take(id)?.reject(new Error(reasonOf(error), { cause: error }));
				}
			});
		},
		close: () => {
			closed = true;
			port.off("message", receive);

			for (const id of [...waiting.keys()]) {
				take(id)?.reject(new Error("the link closed before the other thread answered"));
			}
		},
	};
};
