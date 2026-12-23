import type { PendingWrite } from "@colibri-social/space-sync";
import { describe, expect, it, vi } from "vitest";
import type { AppContext } from "./context.js";
import { handOverPendingWrites } from "./sync-handover.js";

const SPACE = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkchan";

const contextWith = (pending: PendingWrite[]) => {
	const syncHint = vi.fn();

	const ctx = {
		syncEngine: { pendingWrites: () => pending },
		announce: { syncHint },
		log: { info: vi.fn() },
	} as unknown as Pick<AppContext, "syncEngine" | "announce" | "log">;

	return { ctx, syncHint };
};

describe("handing over pending writes", () => {
	it("publishes each waiting write for the next main", () => {
		const { ctx, syncHint } = contextWith([
			{
				space: SPACE,
				author: "did:plc:alice",
				hint: { rev: "3rev1", trigger: "clientHint", notifiedAt: 1_000 },
			},
			{
				space: SPACE,
				author: "did:plc:bob",
				hint: { trigger: "notify", notifiedAt: 2_000 },
			},
		]);

		expect(handOverPendingWrites(ctx)).toBe(2);

		expect(syncHint).toHaveBeenCalledWith(SPACE, "did:plc:alice", {
			rev: "3rev1",
			trigger: "clientHint",
			notifiedAt: 1_000,
		});

		expect(syncHint).toHaveBeenCalledWith(SPACE, "did:plc:bob", {
			trigger: "notify",
			notifiedAt: 2_000,
		});
	});

	it("leaves sweep work to the next main's own sweep", () => {
		const { ctx, syncHint } = contextWith([
			{
				space: SPACE,
				author: "did:plc:alice",
				hint: { trigger: "sweep", notifiedAt: 1_000 },
			},
		]);

		expect(handOverPendingWrites(ctx)).toBe(0);
		expect(syncHint).not.toHaveBeenCalled();
	});
});
