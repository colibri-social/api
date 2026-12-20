import type { BusDelivery, BusHandler, BusLog } from "./bus.js";

const SLOW_HANDLER_MS = 1_000;

const HANDLER_TIMEOUT_MS = 10_000;

export type HandlerLimits<M> = {
	kindOf?: (message: M) => string;
	slowHandlerMs?: number;
	handlerTimeoutMs?: number;
};

type HandlerTiming = {
	kind: string;
	slowMs: number;
	timeoutMs: number;
};

const runHandler = async <M>(
	handler: BusHandler<M>,
	delivery: BusDelivery<M>,
	log: BusLog,
	{ kind, slowMs, timeoutMs }: HandlerTiming,
): Promise<void> => {
	const startedAt = Date.now();
	let timer: ReturnType<typeof setTimeout> | undefined;

	const run = Promise.resolve()
		.then(() => handler(delivery))
		.then(
			() => {
				const ms = Date.now() - startedAt;

				if (ms >= slowMs) {
					log.warn({ kind, ms, local: delivery.local }, "bus.handlerSlow");
				}
			},
			(error: unknown) => {
				log.error({ err: error, kind }, "bus.handlerFailed");
			},
		);

	const expired = new Promise<"timedOut">((resolve) => {
		timer = setTimeout(() => resolve("timedOut"), timeoutMs);
		timer.unref?.();
	});

	const outcome = await Promise.race([run, expired]);

	clearTimeout(timer);

	if (outcome === "timedOut") {
		log.warn({ kind, ms: timeoutMs, local: delivery.local }, "bus.handlerTimedOut");
	}
};

export const dispatch = async <M>(
	handlers: ReadonlySet<BusHandler<M>>,
	delivery: BusDelivery<M>,
	log: BusLog,
	timing: HandlerTiming,
): Promise<void> => {
	for (const handler of [...handlers]) {
		await runHandler(handler, delivery, log, timing);
	}
};

export const timingFor = <M>(limits: HandlerLimits<M>) => {
	const {
		kindOf = () => "message",
		slowHandlerMs = SLOW_HANDLER_MS,
		handlerTimeoutMs = HANDLER_TIMEOUT_MS,
	} = limits;

	return (message: M): HandlerTiming => {
		return {
			kind: kindOf(message),
			slowMs: slowHandlerMs,
			timeoutMs: handlerTimeoutMs,
		};
	};
};
