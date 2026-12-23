import type { AdvisoryLock } from "@colibri-social/appview-db";
import type { PendingWrite } from "@colibri-social/space-sync";
import { afterEach, describe, expect, it, vi } from "vitest";
import { busAnnouncer, type EventMessage } from "./announce.js";
import type { BusHandler } from "./bus.js";
import { createMainRole, type MainRole } from "./cluster/main-role.js";
import type { AppContext } from "./context.js";
import { eventDelivery } from "./event-delivery.js";
import { createHeldHints } from "./held-hints.js";
import { handOverPendingWrites } from "./sync-handover.js";
import type { EventServer } from "./ws/events.js";

const SPACE = "at:space/did:plc:community/social.colibri.beta.channel.text/3lkchan";

const WAITING: PendingWrite = {
	space: SPACE,
	author: "did:plc:alice",
	hint: { rev: "3rev1", trigger: "clientHint", notifiedAt: 1_000 },
};

const roles: MainRole[] = [];

const createCluster = () => {
	const handlers = new Map<string, BusHandler<EventMessage>>();
	let owner: string | null = null;
	let main: string | null = null;

	const lockFor = (id: string): AdvisoryLock => {
		return {
			get held() {
				return owner === id;
			},
			tryAcquire: async () => {
				owner ??= id;

				return owner === id;
			},
			release: async () => {
				if (owner === id) owner = null;
			},
			onLost: () => () => {},
		};
	};

	const node = (id: string, pending: PendingWrite[] = []) => {
		const notifyWrite = vi.fn();
		const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
		const heldHints = createHeldHints();
		let holdsMain = false;

		const publish = (message: EventMessage) => {
			for (const [other, handler] of handlers) {
				void handler({ message, origin: id, lsn: null, local: other === id });
			}
		};

		const ctx = {
			nodeId: id,
			config: { PUBLIC_URL: "https://appview.test", SIGNING_KEY: "a".repeat(64) },
			log,
			sync: { notifyWrite },
			syncEngine: { pendingWrites: () => pending },
			announce: busAnnouncer({ publish }),
		} as unknown as AppContext;

		handlers.set(
			id,
			eventDelivery({
				ctx,
				events: {} as EventServer,
				authz: vi.fn(),
				isMain: () => holdsMain,
				heldHints,
			}),
		);

		const role = createMainRole({
			lock: () => lockFor(id),
			canContend: () => true,
			mainNode: async () => main,
			onAcquired: async () => {
				holdsMain = true;
				main = id;
				heldHints.applyTo(ctx.sync);
			},
			onReleasing: async () => {
				holdsMain = false;
				handOverPendingWrites(ctx);
			},
			onLost: vi.fn(),
			log,
			retryMs: 10,
			pollMs: 5,
		});

		roles.push(role);

		return { role, notifyWrite };
	};

	return { node };
};

afterEach(async () => {
	await Promise.all(roles.splice(0).map((role) => role.stop()));
});

describe("pending writes during a handover", () => {
	it("reach the node that takes over", async () => {
		const { node } = createCluster();
		const old = node("hel-1", [WAITING]);
		const next = node("stl-1");

		old.role.contend();
		await vi.waitFor(() => expect(old.role.held).toBe(true));
		next.role.contend();

		expect(await old.role.yieldTo("stl-1")).toBe(true);
		expect(next.notifyWrite).toHaveBeenCalledWith(SPACE, WAITING.author, WAITING.hint);
	});
});
