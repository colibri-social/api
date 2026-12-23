import { tryParseSpaceRef } from "@colibri-social/space";
import {
	DEFAULT_SWEEP_INTERVAL_MS,
	type EngineLog,
	type SyncEngineOptions,
} from "./engine-options.js";
import { isMissingDelegation, isSpaceDeleted } from "./sync-errors.js";

const REGISTRATION_RETRY_BASE_MS = 5_000;
const REGISTRATION_RETRY_MAX_MS = 60_000;
const DEFAULT_RENEW_MARGIN_MS = 120_000;

type RegistrationState = {
	expiresAt: Date | null;
	registeredAt: Date | null;
	retryAt: Date | null;
	failures: number;
	dormant: boolean;
	released: boolean;
};

export type RegistrationHooks = {
	now: () => Date;
	log: EngineLog;
	isPaused: () => boolean;
	isIdle: (space: string) => boolean;
	markActive: (space: string) => void;
	dropSpace: (space: string) => Promise<void>;
	checkSpaceRev: (space: string, spaceRev: string) => void;
};

export class SpaceRegistrations {
	private readonly registrations = new Map<string, RegistrationState>();
	private readonly registering = new Map<string, Promise<void>>();
	private renewing = false;

	constructor(
		private readonly options: SyncEngineOptions,
		private readonly hooks: RegistrationHooks,
	) {}

	isDormant(space: string): boolean {
		return this.registrations.get(space)?.dormant === true;
	}

	async isBlocked(space: string): Promise<boolean> {
		const authority = tryParseSpaceRef(space)?.authority;

		if (!authority) return false;

		return (await this.options.isBlocked?.(authority)) ?? false;
	}

	forget(space: string): void {
		this.registrations.delete(space);
	}

	renew(space: string): Promise<void> {
		return this.register(space, this.trackSpace(space));
	}

	wake(space: string): void {
		const state = this.registrations.get(space);

		if (!state?.dormant) return;

		state.dormant = false;
		state.retryAt = null;
		state.failures = 0;
		this.hooks.log("space.woken", { space }, "debug");
	}

	async load(): Promise<void> {
		if (!this.options.store.listRegistrations) return;

		const rows = await this.options.store.listRegistrations().catch((error: unknown) => {
			this.hooks.log("listRegistrations.failed", { error });

			return [];
		});

		const recent = this.hooks.now().getTime() - (this.options.idle?.idleSweepIntervalMs ?? 0);

		for (const row of rows) {
			this.registrations.set(row.space, {
				expiresAt: row.expiresAt,
				registeredAt: null,
				retryAt: null,
				failures: 0,
				dormant: !(await this.renewable(row.space)),
				released: false,
			});

			if (row.expiresAt.getTime() > recent) this.hooks.markActive(row.space);
		}
	}

	async ensureRegistered(space: string): Promise<boolean> {
		if (await this.isBlocked(space)) return false;

		const state = this.trackSpace(space);

		if (state.dormant) return false;
		if (this.registrationDue(state, this.hooks.now())) await this.register(space, state);

		return this.registrations.get(space)?.dormant === false;
	}

	async renewDue(): Promise<void> {
		if (this.renewing) return;

		this.renewing = true;

		try {
			const now = this.hooks.now();

			for (const [space, state] of this.registrations) {
				if (this.hooks.isPaused()) break;
				if (!this.registrationDue(state, now)) continue;

				if (this.hooks.isIdle(space)) {
					state.released = true;

					continue;
				}

				await this.register(space, state).catch((error: unknown) =>
					this.hooks.log("registration.renewFailed", { space, error }),
				);
			}
		} finally {
			this.renewing = false;
		}
	}

	async park(space: string, error: unknown): Promise<boolean> {
		if (!isMissingDelegation(error)) return false;

		if (await this.orphaned(space)) {
			this.hooks.log("space.orphaned", { space });
			await this.hooks.dropSpace(space);

			return true;
		}

		const state = this.trackSpace(space);

		if (state.dormant) return true;

		state.dormant = true;
		state.retryAt = null;

		const level = (await this.renewable(space)) ? "warn" : "debug";

		this.hooks.log("space.dormant", { space, failures: state.failures }, level);

		return true;
	}

	private async renewable(space: string): Promise<boolean> {
		return (await this.options.canRenew?.(space)) ?? true;
	}

	private trackSpace(space: string): RegistrationState {
		const existing = this.registrations.get(space);

		if (existing) return existing;

		const fresh: RegistrationState = {
			expiresAt: null,
			registeredAt: null,
			retryAt: null,
			failures: 0,
			dormant: false,
			released: false,
		};

		this.registrations.set(space, fresh);

		return fresh;
	}

	private renewMarginFor(state: RegistrationState): number {
		const configured =
			this.options.registrationRenewMarginMs ??
			Math.max(
				2 * (this.options.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS),
				DEFAULT_RENEW_MARGIN_MS,
			);

		if (!state.expiresAt || !state.registeredAt) return configured;

		const lifetime = state.expiresAt.getTime() - state.registeredAt.getTime();

		if (lifetime <= 0) return configured;

		return Math.min(configured, lifetime / 2);
	}

	private registrationDue(state: RegistrationState, now: Date): boolean {
		if (state.dormant) return false;
		if (state.retryAt) return state.retryAt <= now;
		if (!state.expiresAt) return true;

		return now.getTime() >= state.expiresAt.getTime() - this.renewMarginFor(state);
	}

	private async orphaned(space: string): Promise<boolean> {
		if (!this.options.store.isOrphaned || (await this.isBlocked(space))) return false;

		return this.options.store.isOrphaned(space).catch((error: unknown) => {
			this.hooks.log("isOrphaned.failed", { space, error });

			return false;
		});
	}

	private register(space: string, state: RegistrationState): Promise<void> {
		const pending = this.registering.get(space);

		if (pending) return pending;

		const work = this.reauthorize(space, state).finally(() => this.registering.delete(space));

		this.registering.set(space, work);

		return work;
	}

	private async reauthorize(space: string, state: RegistrationState): Promise<void> {
		if (await this.isBlocked(space)) return;

		const now = this.hooks.now();

		if (state.expiresAt && state.expiresAt <= now && !state.released) {
			this.hooks.log(
				"registration.lapsed",
				{ space, downMs: now.getTime() - state.expiresAt.getTime() },
				state.registeredAt === null ? "debug" : "warn",
			);
		}

		try {
			const { expiresAt, spaceRev } = await this.options.credentials.reauthorize(space);

			state.expiresAt = expiresAt;
			state.registeredAt = now;
			state.retryAt = null;
			state.failures = 0;
			state.dormant = false;
			state.released = false;

			await this.options.store
				.saveRegistration?.({ space, expiresAt })
				.catch((error: unknown) => this.hooks.log("saveRegistration.failed", { space, error }));

			this.hooks.log(
				"registration.renewed",
				{ space, expiresAt: expiresAt.toISOString() },
				"debug",
			);

			if (spaceRev) this.hooks.checkSpaceRev(space, spaceRev);
		} catch (error) {
			if (isSpaceDeleted(error)) {
				await this.hooks.dropSpace(space);

				return;
			}

			if (await this.park(space, error)) return;

			state.failures += 1;

			state.retryAt = new Date(
				now.getTime() +
					Math.min(
						REGISTRATION_RETRY_MAX_MS,
						REGISTRATION_RETRY_BASE_MS * 2 ** (state.failures - 1),
					),
			);

			this.hooks.log("registration.failed", { space, failures: state.failures, error });
		}
	}
}
