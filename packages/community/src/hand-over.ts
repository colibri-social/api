import type { Queryable, Schema } from "@colibri-social/appview-db";
import type { PdsAdmin } from "@colibri-social/space";
import { and, eq, isNotNull, lte } from "drizzle-orm";
import { CommunityCredentialError } from "./credential-errors.js";
import type { CredentialRecord, PasswordLock, StoredCredentials } from "./credentials.js";
import { generatePassword } from "./crypto.js";

export type HandOverState = {
	handedOverBy: string;
	expiresAt: string;
};

export type HandOverRequest = {
	email: string;
	handedOverBy: string;
	ttlMs?: number;
};

export type HandOverResult = {
	password: string;
	identifier: string;
	expiresAt: string;
};

export type ExpiredHandOvers = {
	reset: string[];
	moved: string[];
};

export type HandOverDeps = {
	db: Queryable;
	tables: Schema;
	pdsService: string;
	admin: PdsAdmin | null;
	currentHost?: (community: string) => Promise<string>;
	now: () => Date;
	passwordLock: PasswordLock;
	log?: (event: string, detail: Record<string, unknown>) => void;
	describe: (community: string) => Promise<CredentialRecord | null>;
	load: (community: string) => Promise<StoredCredentials | null>;
	store: (credentials: StoredCredentials, extras: { handOver?: HandOverState }) => Promise<void>;
	evict: (community: string) => void;
};

export const HAND_OVER_TTL_MS = 60 * 60 * 1000;

const sameEndpoint = (a: string, b: string): boolean => {
	return a.replace(/\/$/, "") === b.replace(/\/$/, "");
};

export class HandOvers {
	constructor(private readonly deps: HandOverDeps) {}

	async movedAway(community: string): Promise<boolean> {
		const current = await this.currentHost(community);

		return current !== null && !sameEndpoint(current, this.deps.pdsService);
	}

	start(community: string, request: HandOverRequest): Promise<HandOverResult> {
		return this.deps.passwordLock(community, () => this.giveNewPassword(community, request));
	}

	private async giveNewPassword(
		community: string,
		request: HandOverRequest,
	): Promise<HandOverResult> {
		const unavailable = (message: string) => {
			return new CommunityCredentialError(community, "handOverUnavailable", message);
		};

		const admin = this.deps.admin;

		if (!admin) throw unavailable("no PDS admin password is configured on this AppView");

		const stored = await this.deps.load(community);

		if (!stored || !sameEndpoint(stored.pdsEndpoint, this.deps.pdsService)) {
			throw unavailable(`${community} is not hosted on this AppView's PDS`);
		}

		if (await this.movedAway(community)) {
			throw unavailable(`${community} already lives on another server`);
		}

		await admin.updateAccountEmail(community, request.email);

		const password = generatePassword();

		await admin.updateAccountPassword(community, password);

		const expiresAt = new Date(
			this.deps.now().getTime() + (request.ttlMs ?? HAND_OVER_TTL_MS),
		).toISOString();

		await this.deps.store(
			{ ...stored, password },
			{ handOver: { handedOverBy: request.handedOverBy, expiresAt } },
		);

		this.deps.log?.("credentials.handedOver", { community, expiresAt });

		return { password, identifier: stored.identifier, expiresAt };
	}

	async expire(): Promise<ExpiredHandOvers> {
		const table = this.deps.tables.communityCredentials;

		const due = await this.deps.db
			.select({ community: table.community })
			.from(table)
			.where(
				and(
					isNotNull(table.handOverExpiresAt),
					lte(table.handOverExpiresAt, this.deps.now().toISOString()),
				),
			);

		const result: ExpiredHandOvers = { reset: [], moved: [] };

		for (const { community } of due) {
			if (await this.movedAway(community)) {
				await this.markMoved(community);
				result.moved.push(community);

				continue;
			}

			const reset = await this.deps.passwordLock(community, () => this.takeBack(community));

			if (reset) result.reset.push(community);
		}

		return result;
	}

	private async takeBack(community: string): Promise<boolean> {
		const stored = await this.deps.load(community);
		const admin = this.deps.admin;

		if (!stored || !admin) return false;

		const password = generatePassword();

		await admin.updateAccountPassword(community, password);
		await this.deps.store({ ...stored, password }, {});
		this.deps.log?.("credentials.handOverExpired", { community });

		return true;
	}

	async hostChanged(community: string): Promise<boolean> {
		const record = await this.deps.describe(community);

		if (!record) return false;

		const current = await this.currentHost(community);

		this.deps.evict(community);

		if (current === null || sameEndpoint(current, record.pdsEndpoint)) return false;

		await this.markMoved(community);

		this.deps.log?.("credentials.hostChanged", {
			community,
			from: record.pdsEndpoint,
			to: current,
		});

		return true;
	}

	private async currentHost(community: string): Promise<string | null> {
		if (!this.deps.currentHost) return null;

		return this.deps.currentHost(community).catch(() => null);
	}

	private async markMoved(community: string): Promise<void> {
		const table = this.deps.tables.communityCredentials;

		await this.deps.db
			.update(table)
			.set({
				handedOverBy: null,
				handOverExpiresAt: null,
				needsReauthAt: this.deps.now().toISOString(),
			})
			.where(eq(table.community, community));

		this.deps.evict(community);
		this.deps.log?.("credentials.needsReauth", { community });
	}
}
