import type { AppContext } from "./context.js";

export const handOverPendingWrites = (
	ctx: Pick<AppContext, "sync" | "announce" | "log">,
): number => {
	const pending = ctx.sync.pendingWrites().filter((write) => write.hint.trigger !== "sweep");

	for (const write of pending) {
		ctx.announce.syncHint(write.space, write.author, write.hint);
	}

	if (pending.length > 0) {
		ctx.log.info({ writes: pending.length }, "sync.pendingHandedOver");
	}

	return pending.length;
};
