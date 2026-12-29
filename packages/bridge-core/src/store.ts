import { DatabaseSync } from "node:sqlite";
import { canonicalSpaceUri } from "@colibri-social/lexicons";
import type { BlobRef } from "./client.js";
import type { HistoryLimit, InboundEvent, RoomAccess } from "./connector.js";

export type MappingKind = "message" | "reaction" | "thread";

export type Mapping = {
	registration: string;
	channel: string;
	kind: MappingKind;
	remoteId: string;
	rkey: string;
	origin: "remote" | "colibri";
};

export type MappingKey = Pick<Mapping, "registration" | "kind">;

export type BackfillProgress = {
	state: "running" | "done" | "failed";
	from: string;
	until: string;
	cursor?: string;
	thread?: { id: string; cursor?: string };
	threadsDone: string[];
	imported: number;
	reached?: string;
	failure?: RoomAccess;
	limit?: HistoryLimit;
};

export type CachedAvatar = { url: string; blob: BlobRef };

export type PendingEvent = {
	id: number;
	portal: string;
	receivedAt: number;
	event: InboundEvent;
};

export type StoredReaction = { emoji: string; reactor: string };

export interface BridgeStore {
	byRemote(key: MappingKey & { remoteId: string }): Promise<Mapping | null>;
	byColibri(key: MappingKey & { rkey: string }): Promise<Mapping | null>;
	list(key: MappingKey): Promise<Mapping[]>;
	put(mapping: Mapping): Promise<void>;
	remove(key: MappingKey & { rkey: string }): Promise<void>;
	avatar(registration: string, remoteId: string): Promise<CachedAvatar | null>;
	putAvatar(registration: string, remoteId: string, avatar: CachedAvatar): Promise<void>;
	removeAvatar(registration: string, remoteId: string): Promise<void>;
	addReactor(key: string, reactor: string): Promise<number>;
	removeReactor(key: string, reactor: string): Promise<number>;
	reactions(message: string): Promise<StoredReaction[]>;
	backfill(key: string): Promise<BackfillProgress | null>;
	putBackfill(key: string, progress: BackfillProgress): Promise<void>;
	addPending(pending: Omit<PendingEvent, "id">): Promise<number>;
	pending(): Promise<PendingEvent[]>;
	removePending(id: number): Promise<void>;
	connectedAt(): Promise<number | null>;
	putConnectedAt(at: number): Promise<void>;
	registrations(): Promise<string[]>;
	purge(registration: string): Promise<void>;
	close(): Promise<void>;
}

const LEGACY_SPACE_PATTERN = "%at://%/space/%";

export const canonicalSpaceRefs = (value: string): string => {
	return value.split(" ").map(canonicalSpaceUri).join(" ");
};

const canonicalMapping = (mapping: Mapping): Mapping => {
	return {
		...mapping,
		channel: canonicalSpaceUri(mapping.channel),
		rkey: canonicalSpaceRefs(mapping.rkey),
	};
};

const mappingKey = (registration: string, kind: string, id: string) => {
	return `${registration} ${kind} ${id}`;
};

const registrationOf = (key: string): string => {
	return key.split(" ").slice(0, 2).join(" ");
};

export class MemoryBridgeStore implements BridgeStore {
	private readonly remote = new Map<string, Mapping>();
	private readonly colibri = new Map<string, Mapping>();
	private readonly avatars = new Map<string, CachedAvatar>();
	private readonly reactors = new Map<string, Set<string>>();
	private readonly backfills = new Map<string, BackfillProgress>();
	private readonly events = new Map<number, PendingEvent>();
	private lastEvent = 0;
	private connected: number | null = null;

	async byRemote(key: MappingKey & { remoteId: string }): Promise<Mapping | null> {
		return this.remote.get(mappingKey(key.registration, key.kind, key.remoteId)) ?? null;
	}

	async byColibri(key: MappingKey & { rkey: string }): Promise<Mapping | null> {
		const rkey = canonicalSpaceRefs(key.rkey);

		return this.colibri.get(mappingKey(key.registration, key.kind, rkey)) ?? null;
	}

	async list(key: MappingKey): Promise<Mapping[]> {
		return [...this.colibri.values()].filter(
			(mapping) => mapping.registration === key.registration && mapping.kind === key.kind,
		);
	}

	async put(mapping: Mapping): Promise<void> {
		const canonical = canonicalMapping(mapping);

		this.remote.set(
			mappingKey(canonical.registration, canonical.kind, canonical.remoteId),
			canonical,
		);

		this.colibri.set(mappingKey(canonical.registration, canonical.kind, canonical.rkey), canonical);
	}

	async remove(key: MappingKey & { rkey: string }): Promise<void> {
		const mapping = await this.byColibri(key);

		if (!mapping) return;

		this.colibri.delete(mappingKey(key.registration, key.kind, mapping.rkey));
		this.remote.delete(mappingKey(key.registration, key.kind, mapping.remoteId));
	}

	async avatar(registration: string, remoteId: string): Promise<CachedAvatar | null> {
		return this.avatars.get(`${registration} ${remoteId}`) ?? null;
	}

	async putAvatar(registration: string, remoteId: string, avatar: CachedAvatar): Promise<void> {
		this.avatars.set(`${registration} ${remoteId}`, avatar);
	}

	async removeAvatar(registration: string, remoteId: string): Promise<void> {
		this.avatars.delete(`${registration} ${remoteId}`);
	}

	async addReactor(key: string, reactor: string): Promise<number> {
		const held = this.reactors.get(key) ?? new Set<string>();

		held.add(reactor);
		this.reactors.set(key, held);

		return held.size;
	}

	async removeReactor(key: string, reactor: string): Promise<number> {
		const held = this.reactors.get(key);

		if (!held) return 0;

		held.delete(reactor);

		if (held.size === 0) this.reactors.delete(key);

		return held.size;
	}

	async backfill(key: string): Promise<BackfillProgress | null> {
		const progress = this.backfills.get(canonicalSpaceRefs(key));

		return progress ? structuredClone(progress) : null;
	}

	async putBackfill(key: string, progress: BackfillProgress): Promise<void> {
		this.backfills.set(canonicalSpaceRefs(key), structuredClone(progress));
	}

	async reactions(message: string): Promise<StoredReaction[]> {
		const prefix = `${message} `;

		return [...this.reactors]
			.filter(([key]) => key.startsWith(prefix))
			.flatMap(([key, reactors]) =>
				[...reactors].map((reactor) => ({ emoji: key.slice(prefix.length), reactor })),
			);
	}

	async addPending(pending: Omit<PendingEvent, "id">): Promise<number> {
		const id = ++this.lastEvent;

		this.events.set(id, structuredClone({ ...pending, id }));

		return id;
	}

	async pending(): Promise<PendingEvent[]> {
		return structuredClone([...this.events.values()]);
	}

	async removePending(id: number): Promise<void> {
		this.events.delete(id);
	}

	async connectedAt(): Promise<number | null> {
		return this.connected;
	}

	async putConnectedAt(at: number): Promise<void> {
		this.connected = at;
	}

	async registrations(): Promise<string[]> {
		return [
			...new Set(
				[
					...this.colibri.keys(),
					...this.avatars.keys(),
					...this.reactors.keys(),
					...this.backfills.keys(),
					...[...this.events.values()].map((pending) => pending.portal),
				].map(registrationOf),
			),
		];
	}

	async purge(registration: string): Promise<void> {
		const prefix = `${registration} `;

		for (const map of [this.remote, this.colibri, this.avatars, this.reactors, this.backfills]) {
			for (const key of map.keys()) if (key.startsWith(prefix)) map.delete(key);
		}

		for (const [id, pending] of this.events) {
			if (pending.portal.startsWith(prefix)) this.events.delete(id);
		}
	}

	async close(): Promise<void> {}
}

type MappingRow = {
	registration: string;
	channel: string;
	kind: MappingKind;
	remote_id: string;
	rkey: string;
	origin: "remote" | "colibri";
};

const toMapping = (row: MappingRow | undefined): Mapping | null => {
	return row
		? {
				registration: row.registration,
				channel: row.channel,
				kind: row.kind,
				remoteId: row.remote_id,
				rkey: row.rkey,
				origin: row.origin,
			}
		: null;
};

export class SqliteBridgeStore implements BridgeStore {
	private readonly db: DatabaseSync;

	constructor(path: string) {
		this.db = new DatabaseSync(path);

		this.db.exec(`
			PRAGMA journal_mode = WAL;
			CREATE TABLE IF NOT EXISTS mappings (
				registration TEXT NOT NULL,
				channel TEXT NOT NULL,
				kind TEXT NOT NULL,
				remote_id TEXT NOT NULL,
				rkey TEXT NOT NULL,
				origin TEXT NOT NULL,
				PRIMARY KEY (registration, kind, remote_id)
			);
			CREATE UNIQUE INDEX IF NOT EXISTS mappings_rkey_idx ON mappings (registration, kind, rkey);
			DROP TABLE IF EXISTS avatars;
			CREATE TABLE IF NOT EXISTS author_avatars (
				registration TEXT NOT NULL,
				remote_id TEXT NOT NULL,
				url TEXT NOT NULL,
				blob TEXT NOT NULL,
				PRIMARY KEY (registration, remote_id)
			);
			CREATE TABLE IF NOT EXISTS reactors (
				key TEXT NOT NULL,
				reactor TEXT NOT NULL,
				PRIMARY KEY (key, reactor)
			);
			CREATE TABLE IF NOT EXISTS backfills (
				key TEXT PRIMARY KEY,
				progress TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS pending_events (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				portal TEXT NOT NULL,
				received_at INTEGER NOT NULL,
				event TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS stream_state (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				connected_at INTEGER NOT NULL
			);
		`);

		this.canonicalizeSpaceUris();
	}

	private canonicalizeSpaceUris(): void {
		const mappings = this.db
			.prepare("SELECT * FROM mappings WHERE rkey LIKE ? OR channel LIKE ?")
			.all(LEGACY_SPACE_PATTERN, LEGACY_SPACE_PATTERN) as MappingRow[];

		const backfills = this.db
			.prepare("SELECT key, progress FROM backfills WHERE key LIKE ?")
			.all(LEGACY_SPACE_PATTERN) as { key: string; progress: string }[];

		if (mappings.length === 0 && backfills.length === 0) return;

		const dropDuplicate = this.db.prepare(
			"DELETE FROM mappings WHERE registration = ? AND kind = ? AND rkey = ? AND remote_id != ?",
		);

		const rewrite = this.db.prepare(
			"UPDATE mappings SET channel = ?, rkey = ? WHERE registration = ? AND kind = ? AND remote_id = ?",
		);

		const keepBackfill = this.db.prepare(
			"INSERT OR IGNORE INTO backfills (key, progress) VALUES (?, ?)",
		);

		const dropBackfill = this.db.prepare("DELETE FROM backfills WHERE key = ?");

		this.db.exec("BEGIN");

		try {
			for (const row of mappings) {
				const rkey = canonicalSpaceRefs(row.rkey);

				dropDuplicate.run(row.registration, row.kind, rkey, row.remote_id);

				rewrite.run(
					canonicalSpaceUri(row.channel),
					rkey,
					row.registration,
					row.kind,
					row.remote_id,
				);
			}

			for (const row of backfills) {
				keepBackfill.run(canonicalSpaceRefs(row.key), row.progress);
				dropBackfill.run(row.key);
			}

			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");

			throw error;
		}
	}

	async byRemote(key: MappingKey & { remoteId: string }): Promise<Mapping | null> {
		return toMapping(
			this.db
				.prepare("SELECT * FROM mappings WHERE registration = ? AND kind = ? AND remote_id = ?")
				.get(key.registration, key.kind, key.remoteId) as MappingRow | undefined,
		);
	}

	async byColibri(key: MappingKey & { rkey: string }): Promise<Mapping | null> {
		return toMapping(
			this.db
				.prepare("SELECT * FROM mappings WHERE registration = ? AND kind = ? AND rkey = ?")
				.get(key.registration, key.kind, canonicalSpaceRefs(key.rkey)) as MappingRow | undefined,
		);
	}

	async list(key: MappingKey): Promise<Mapping[]> {
		return (
			this.db
				.prepare("SELECT * FROM mappings WHERE registration = ? AND kind = ?")
				.all(key.registration, key.kind) as MappingRow[]
		).flatMap((row) => toMapping(row) ?? []);
	}

	async put(mapping: Mapping): Promise<void> {
		const canonical = canonicalMapping(mapping);

		this.db
			.prepare(
				"INSERT OR REPLACE INTO mappings (registration, channel, kind, remote_id, rkey, origin) VALUES (?, ?, ?, ?, ?, ?)",
			)
			.run(
				canonical.registration,
				canonical.channel,
				canonical.kind,
				canonical.remoteId,
				canonical.rkey,
				canonical.origin,
			);
	}

	async remove(key: MappingKey & { rkey: string }): Promise<void> {
		this.db
			.prepare("DELETE FROM mappings WHERE registration = ? AND kind = ? AND rkey = ?")
			.run(key.registration, key.kind, canonicalSpaceRefs(key.rkey));
	}

	async avatar(registration: string, remoteId: string): Promise<CachedAvatar | null> {
		const row = this.db
			.prepare("SELECT url, blob FROM author_avatars WHERE registration = ? AND remote_id = ?")
			.get(registration, remoteId) as { url: string; blob: string } | undefined;

		return row ? { url: row.url, blob: JSON.parse(row.blob) as BlobRef } : null;
	}

	async putAvatar(registration: string, remoteId: string, avatar: CachedAvatar): Promise<void> {
		this.db
			.prepare(
				"INSERT OR REPLACE INTO author_avatars (registration, remote_id, url, blob) VALUES (?, ?, ?, ?)",
			)
			.run(registration, remoteId, avatar.url, JSON.stringify(avatar.blob));
	}

	async removeAvatar(registration: string, remoteId: string): Promise<void> {
		this.db
			.prepare("DELETE FROM author_avatars WHERE registration = ? AND remote_id = ?")
			.run(registration, remoteId);
	}

	private reactorCount(key: string): number {
		const row = this.db.prepare("SELECT COUNT(*) AS count FROM reactors WHERE key = ?").get(key) as
			| { count: number }
			| undefined;

		return Number(row?.count ?? 0);
	}

	async addReactor(key: string, reactor: string): Promise<number> {
		this.db
			.prepare("INSERT OR IGNORE INTO reactors (key, reactor) VALUES (?, ?)")
			.run(key, reactor);

		return this.reactorCount(key);
	}

	async removeReactor(key: string, reactor: string): Promise<number> {
		this.db.prepare("DELETE FROM reactors WHERE key = ? AND reactor = ?").run(key, reactor);

		return this.reactorCount(key);
	}

	async backfill(key: string): Promise<BackfillProgress | null> {
		const row = this.db
			.prepare("SELECT progress FROM backfills WHERE key = ?")
			.get(canonicalSpaceRefs(key)) as { progress: string } | undefined;

		return row ? (JSON.parse(row.progress) as BackfillProgress) : null;
	}

	async putBackfill(key: string, progress: BackfillProgress): Promise<void> {
		this.db
			.prepare("INSERT OR REPLACE INTO backfills (key, progress) VALUES (?, ?)")
			.run(canonicalSpaceRefs(key), JSON.stringify(progress));
	}

	async reactions(message: string): Promise<StoredReaction[]> {
		const prefix = `${message} `;

		const rows = this.db
			.prepare("SELECT key, reactor FROM reactors WHERE key >= ? AND key < ?")
			.all(prefix, `${message}!`) as { key: string; reactor: string }[];

		return rows.map((row) => ({
			emoji: row.key.slice(prefix.length),
			reactor: row.reactor,
		}));
	}

	async addPending({ portal, receivedAt, event }: Omit<PendingEvent, "id">): Promise<number> {
		const { lastInsertRowid } = this.db
			.prepare("INSERT INTO pending_events (portal, received_at, event) VALUES (?, ?, ?)")
			.run(portal, receivedAt, JSON.stringify(event));

		return Number(lastInsertRowid);
	}

	async pending(): Promise<PendingEvent[]> {
		const rows = this.db.prepare("SELECT * FROM pending_events ORDER BY id").all() as {
			id: number;
			portal: string;
			received_at: number;
			event: string;
		}[];

		return rows.map((row) => ({
			id: row.id,
			portal: row.portal,
			receivedAt: row.received_at,
			event: JSON.parse(row.event) as InboundEvent,
		}));
	}

	async removePending(id: number): Promise<void> {
		this.db.prepare("DELETE FROM pending_events WHERE id = ?").run(id);
	}

	async connectedAt(): Promise<number | null> {
		const row = this.db.prepare("SELECT connected_at AS at FROM stream_state").get() as
			| { at: number }
			| undefined;

		return row?.at ?? null;
	}

	async putConnectedAt(at: number): Promise<void> {
		this.db.prepare("INSERT OR REPLACE INTO stream_state (id, connected_at) VALUES (1, ?)").run(at);
	}

	async registrations(): Promise<string[]> {
		const rows = this.db
			.prepare(
				`SELECT registration AS key FROM mappings
				UNION SELECT registration FROM author_avatars
				UNION SELECT key FROM reactors
				UNION SELECT key FROM backfills
				UNION SELECT portal FROM pending_events`,
			)
			.all() as { key: string }[];

		return [...new Set(rows.map((row) => registrationOf(row.key)))];
	}

	async purge(registration: string): Promise<void> {
		const prefix = `${registration} `;

		this.db.exec("BEGIN");

		try {
			this.db.prepare("DELETE FROM mappings WHERE registration = ?").run(registration);
			this.db.prepare("DELETE FROM author_avatars WHERE registration = ?").run(registration);

			this.db
				.prepare("DELETE FROM reactors WHERE substr(key, 1, ?) = ?")
				.run(prefix.length, prefix);

			this.db
				.prepare("DELETE FROM backfills WHERE substr(key, 1, ?) = ?")
				.run(prefix.length, prefix);

			this.db
				.prepare("DELETE FROM pending_events WHERE substr(portal, 1, ?) = ?")
				.run(prefix.length, prefix);

			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");

			throw error;
		}
	}

	async close(): Promise<void> {
		this.db.close();
	}
}
