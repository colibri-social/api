import type { PushEnvironment, PushPlatform, Schema } from "@colibri-social/appview-db";
import { and, eq } from "drizzle-orm";
import type { NotificationDeps } from "./deps.js";
import { nextId } from "./id.js";

export type PushSubscriptionRow = Schema["pushSubscriptions"]["$inferSelect"];

export type RegisterWebPushInput = {
	actor: string;
	platform: PushPlatform;
	endpoint: string;
	p256dh: string;
	auth: string;
};

export type RegisterFcmInput = {
	actor: string;
	platform: PushPlatform;
	token: string;
};

export type RegisterApnsInput = {
	actor: string;
	platform: PushPlatform;
	token: string;
	environment: PushEnvironment;
};

export const registerWebPush = async (
	deps: NotificationDeps,
	input: RegisterWebPushInput,
): Promise<void> => {
	const { pushSubscriptions } = deps.tables;

	const current = {
		actor: input.actor,
		platform: input.platform,
		p256dh: input.p256dh,
		auth: input.auth,
	};

	await deps.db
		.insert(pushSubscriptions)
		.values({
			...current,
			id: nextId(),
			provider: "webpush",
			endpoint: input.endpoint,
			token: null,
			createdAt: deps.now(),
		})
		.onConflictDoUpdate({
			target: [pushSubscriptions.provider, pushSubscriptions.endpoint],
			set: current,
		});
};

export const registerFcm = async (
	deps: NotificationDeps,
	input: RegisterFcmInput,
): Promise<void> => {
	const { pushSubscriptions } = deps.tables;

	const current = {
		actor: input.actor,
		platform: input.platform,
	};

	await deps.db
		.insert(pushSubscriptions)
		.values({
			...current,
			id: nextId(),
			provider: "fcm",
			endpoint: null,
			p256dh: null,
			auth: null,
			token: input.token,
			createdAt: deps.now(),
		})
		.onConflictDoUpdate({
			target: [pushSubscriptions.provider, pushSubscriptions.token],
			set: current,
		});
};

export const registerApns = async (
	deps: NotificationDeps,
	input: RegisterApnsInput,
): Promise<void> => {
	const { pushSubscriptions } = deps.tables;

	const current = {
		actor: input.actor,
		platform: input.platform,
		environment: input.environment,
	};

	await deps.db
		.insert(pushSubscriptions)
		.values({
			...current,
			id: nextId(),
			provider: "apns",
			endpoint: null,
			p256dh: null,
			auth: null,
			token: input.token.toLowerCase(),
			createdAt: deps.now(),
		})
		.onConflictDoUpdate({
			target: [pushSubscriptions.provider, pushSubscriptions.token],
			set: current,
		});
};

export const unregisterWebPush = async (
	deps: NotificationDeps,
	actor: string,
	endpoint: string,
): Promise<void> => {
	await deps.db
		.delete(deps.tables.pushSubscriptions)
		.where(
			and(
				eq(deps.tables.pushSubscriptions.actor, actor),
				eq(deps.tables.pushSubscriptions.provider, "webpush"),
				eq(deps.tables.pushSubscriptions.endpoint, endpoint),
			),
		);
};

export const unregisterFcm = async (
	deps: NotificationDeps,
	actor: string,
	token: string,
): Promise<void> => {
	await deps.db
		.delete(deps.tables.pushSubscriptions)
		.where(
			and(
				eq(deps.tables.pushSubscriptions.actor, actor),
				eq(deps.tables.pushSubscriptions.provider, "fcm"),
				eq(deps.tables.pushSubscriptions.token, token),
			),
		);
};

export const unregisterApns = async (
	deps: NotificationDeps,
	actor: string,
	token: string,
): Promise<void> => {
	await deps.db
		.delete(deps.tables.pushSubscriptions)
		.where(
			and(
				eq(deps.tables.pushSubscriptions.actor, actor),
				eq(deps.tables.pushSubscriptions.provider, "apns"),
				eq(deps.tables.pushSubscriptions.token, token.toLowerCase()),
			),
		);
};

export const listSubscriptionsForActor = async (
	deps: NotificationDeps,
	actor: string,
): Promise<PushSubscriptionRow[]> => {
	return deps.db
		.select()
		.from(deps.tables.pushSubscriptions)
		.where(eq(deps.tables.pushSubscriptions.actor, actor));
};

export const removeSubscriptionById = async (deps: NotificationDeps, id: string): Promise<void> => {
	await deps.db
		.delete(deps.tables.pushSubscriptions)
		.where(eq(deps.tables.pushSubscriptions.id, id));
};
