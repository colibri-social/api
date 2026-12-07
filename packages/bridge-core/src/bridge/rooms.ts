import type { RegistrationView } from "../client.js";
import { canRelay } from "../connector.js";
import type { BridgeCore } from "./core.js";
import { registrationKey } from "./keys.js";

export class RoomPushes {
	private readonly pushes = new Map<string, Promise<void>>();
	private readonly queued = new Set<string>();

	constructor(private readonly core: BridgeCore) {}

	get pending(): Promise<void>[] {
		return [...this.pushes.values()];
	}

	queue(registration: RegistrationView): void {
		const core = this.core;
		const key = registrationKey(registration.community, registration.id);

		if (this.pushes.has(key)) {
			this.queued.add(key);

			return;
		}

		const push = this.push(registration)
			.catch((error) => {
				core.log.warn(
					{ registration: registration.id, error: String(error) },
					"bridge.rooms.pushFailed",
				);
			})
			.finally(() => {
				this.pushes.delete(key);

				if (!this.queued.delete(key) || core.stopped) return;

				const current = core.registrations.find(
					(entry) => registrationKey(entry.community, entry.id) === key,
				);

				if (current) this.queue(current);
			});

		this.pushes.set(key, push);
	}

	private async push(registration: RegistrationView): Promise<void> {
		const connector = this.core.options.connector;

		if (!canRelay(connector)) return;

		const rooms = await connector.listRooms(registration.remoteSpace);

		await this.core.options.client.putRemoteRooms(
			{ community: registration.community, registration: registration.id },
			rooms.map((room) => ({
				id: room.id,
				name: room.name,
				...(room.kind ? { kind: room.kind } : {}),
				...(room.parent ? { parent: room.parent } : {}),
				...(room.access ? { access: room.access } : {}),
			})),
		);
	}
}
