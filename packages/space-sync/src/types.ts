export type SyncSpace = {
	uri: string;
	authority: string;
};

export type RepoSyncState = "pending" | "active" | "diverged" | "error" | "gone";

export type RepoCursor = {
	space: string;
	author: string;
	appliedRev: string | null;
	setHashBase64: string | null;
	state: RepoSyncState;
	consecutiveFailures: number;
	retryAfter: Date | null;
};

export type SweptRepo = Pick<RepoCursor, "author" | "appliedRev" | "state" | "retryAfter"> & {
	hasEmptySet: boolean;
};

export type RecordWrite = {
	collection: string;
	rkey: string;
	cid: string;
	value: Record<string, unknown>;
	rev?: string;
	replayed?: boolean;
	recovered?: boolean;
};

export type StoredRecord = {
	collection: string;
	rkey: string;
	cid: string;
};

export type RecordDelete = {
	collection: string;
	rkey: string;
	previous?: Record<string, unknown>;
};

export type SyncTrigger = "notify" | "clientHint" | "sweep";

export type ChangeTiming = {
	trigger: SyncTrigger;
	notifiedAt: number | null;
	startedAt: number;
	committedAt: number;
};

export type RepoChange = {
	space: string;
	author: string;
	puts: RecordWrite[];
	deletes: RecordDelete[];
	timing?: ChangeTiming;
};

export type CommittedCursor = Pick<
	RepoCursor,
	"space" | "author" | "appliedRev" | "setHashBase64" | "state"
>;

export type NotifyRegistration = {
	space: string;
	expiresAt: Date;
};

export type SyncStore = {
	listSpaces(): Promise<SyncSpace[]>;
	listRegistrations?(): Promise<NotifyRegistration[]>;
	saveRegistration?(registration: NotifyRegistration): Promise<void>;
	isOrphaned?(space: string): Promise<boolean>;
	listCursors(space: string): Promise<SweptRepo[]>;
	expectedRepos?(space: string): Promise<string[]>;
	sweepEligible?(space: string): Promise<boolean>;
	hostedAuthors?(space: string, authors: readonly string[]): Promise<string[]>;
	isHosted?(space: string, author: string): Promise<boolean>;
	spacesUnsupported?(space: string, author: string, host: string): Promise<void>;
	listParkedHosts?(): Promise<string[]>;
	parkHost?(host: string, reason: string, lastError: string): Promise<void>;
	unparkHost?(host: string): Promise<void>;
	loadCursor(space: string, author: string): Promise<RepoCursor | null>;
	saveCursor(cursor: RepoCursor): Promise<void>;
	commit(change: RepoChange, cursor: CommittedCursor): Promise<void>;
	replace(change: Omit<RepoChange, "deletes">, cursor: CommittedCursor): Promise<StoredRecord[]>;
	dropRepo(space: string, author: string): Promise<void>;
	dropSpace(space: string): Promise<void>;
};

export type RepoHostResolver = {
	hostFor(did: string): Promise<string>;
	refresh?(did: string): Promise<string>;
	forget?(did: string): Promise<void>;
};

export type SyncLogLevel = "debug" | "warn";

export type SyncLog = (
	event: string,
	detail: Record<string, unknown>,
	level?: SyncLogLevel,
) => void;

export type SyncEvents = {
	changed: (change: RepoChange) => void;
	repoGone: (space: string, author: string) => void;
	spaceDeleted: (space: string) => void;
	diverged: (space: string, author: string) => void;
	failed: (space: string, author: string, error: unknown) => void;
};
