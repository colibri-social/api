import type { AppContext } from "./context.js";

export const handOverPendingWrites = (
	ctx: Pick<AppContext, "syncEngine" | "announce" | "log">,
): number => {
	const pending = ctx.syncEngine.pendingWrites().filter((write) => write.hint.trigger !== "sweep");

	for (const write of pending) {
		ctx.announce.syncHint(write.space, write.author, write.hint);
	}

	if (pending.length > 0) {
		ctx.log.info({ writes: pending.length }, "sync.pendingHandedOver");
	}

	return pending.length;
};
