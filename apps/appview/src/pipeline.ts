import { communitySpaceUris, purgeCommunity } from "@colibri-social/community";
import { COLLECTIONS, LABEL_VALUES, SPACE_TYPES } from "@colibri-social/lexicons";
import {
	deliverMessageDeleted,
	deliverMessageEdited,
	deliverNotification,
	hydrateNotifications,
	type IndexedNotificationRow,
	indexMessage,
	type PushAttachment,
	type PushPlace,
	type PushRouting,
	type PushSenderProfile,
	pushSuppressedFor,
	removeNotificationsForMessage,
	resolvePlace,
	resolveReadTarget,
	unreadCount,
} from "@colibri-social/notifications";
import {
	emojiSubjectOwner,
	isChannelSpace,
	isPersonalSpace,
	isThreadSpace,
	messageTimeRefusal,
	spaceContextFor,
} from "@colibri-social/projections";
import {
	type SpaceRecordPointer,
	sameSpaceRecordPointer,
	tidTime,
	trySpaceRecordUri,
} from "@colibri-social/space";
import type { RepoChange } from "@colibri-social/space-sync";
import { and, eq, isNull, lte } from "drizzle-orm";
import {
	categoryEvent,
	communityEvent,
	memberEvent,
	memberGoneEvent,
	notificationEvent,
	preferencesEvent,
	readCursorEvent,
	roleEvent,
	seenEvent,
	threadEvent,
} from "./announce.js";
import type { BaseContext } from "./context-base.js";
import { republishWhenPreviewsSettle } from "./embed-republish.js";
import { ensureEmojiTracked } from "./emoji/backfill.js";
import { announceLibrary } from "./emoji/library.js";
import { createHistoryChanges } from "./history-changes.js";
import { announceLabels, messagePlace } from "./message-place.js";
import { recordPlacement } from "./message-placement.js";
import { count, observe, record } from "./metrics.js";
import { notificationDeps as buildNotificationDeps } from "./notification-deps.js";
import { pushDelivery } from "./push-delivery.js";
import { loadPreferences } from "./routes/actor.js";
import { reopenThread } from "./routes/thread-write.js";
import { reportFailure } from "./sentry.js";
import { ActorViews, type ProfileView } from "./views/actor.js";
import { ChannelViews, type LatePreviewTarget, type MessageView } from "./views/channel.js";
import { CommunityViews } from "./views/community.js";
import { ThreadViews } from "./views/thread.js";
import { publishThreadToUser } from "./views/thread-follows.js";

type ServableNotification = {
	row: IndexedNotificationRow;
	routing: PushRouting;
};

const SLOW_DELIVERY_MS = 2_000;
const RECOVERED_LIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

type Deps = {
	ctx: BaseContext;
};

type LabelValue = {
	subject?: { did?: string; collection?: string; rkey?: string };
	val?: string;
	neg?: boolean;
};

const messageUriOf = (space: string, pointer: SpaceRecordPointer) => {
	return trySpaceRecordUri(space, pointer.did, COLLECTIONS.message, pointer.rkey);
};

const messagePointerOf = (space: string, uri: unknown, ref: unknown): SpaceRecordPointer | null => {
	const fallback = ref as Partial<SpaceRecordPointer> | undefined;

	return sameSpaceRecordPointer(
		space,
		COLLECTIONS.message,
		typeof uri === "string" ? uri : undefined,
		typeof fallback?.did === "string" && typeof fallback.rkey === "string"
			? { did: fallback.did, rkey: fallback.rkey }
			: undefined,
	);
};

const recoveredLongAgo = (now: string, rkey: string): boolean => {
	const keyTime = tidTime(rkey);

	return keyTime !== null && Date.parse(now) - keyTime > RECOVERED_LIVE_WINDOW_MS;
};

const announcedByBridgeRoute = (
	change: RepoChange,
	value: Record<string, unknown> | undefined,
): boolean => {
	if (spaceContextFor(change.space)?.authority !== change.author) return false;
	if (!value) return true;

	const bridged = value.bridged as { imported?: unknown } | undefined;

	return bridged !== undefined && bridged.imported !== true;
};

const messageDeleted = (change: RepoChange, rkey: string) => {
	const subject = { did: change.author, rkey };
	const subjectUri = messageUriOf(change.space, subject);

	return {
		$type: "social.colibri.beta.sync.defs#messageEvent",
		event: "delete",
		channel: change.space,
		subject,
		...(subjectUri ? { subjectUri } : {}),
	};
};

const reactionFrame = (
	event: "create" | "delete",
	change: RepoChange,
	value: Record<string, unknown>,
	rkey: string,
) => {
	const target = messagePointerOf(change.space, value.uri, value.target) ?? {
		did: change.author,
		rkey,
	};

	const uri = messageUriOf(change.space, target);

	return {
		$type: "social.colibri.beta.sync.defs#reactionEvent",
		event,
		channel: change.space,
		target,
		...(uri ? { uri } : {}),
		reaction: { did: change.author, rkey },
		emoji: value.emoji ?? "",
		actor: change.author,
		...customEmojiOf(value),
		...bridgedReactorOf(change, value),
	};
};

const customEmojiOf = (value: Record<string, unknown>) => {
	const ref = value.customEmoji as Record<string, unknown> | undefined;

	if (typeof ref?.uri !== "string") return {};

	return {
		customEmoji: {
			uri: ref.uri,
			...(typeof ref.cid === "string" ? { cid: ref.cid } : {}),
		},
	};
};

const bridgedReactorOf = (change: RepoChange, value: Record<string, unknown>) => {
	const bridged = value.bridged as Record<string, unknown> | undefined;

	if (!bridged || spaceContextFor(change.space)?.authority !== change.author) return {};

	return {
		bridged: {
			registration: bridged.registration,
			platform: bridged.platform,
			remoteId: bridged.remoteId,
			name: bridged.name,
		},
	};
};

const DELIVER_NOTIFICATION = "social.colibri.beta.federation.deliverNotification";

const DELIVER_READ = "social.colibri.beta.federation.deliverRead";

const RETRACT = "social.colibri.beta.federation.retract";

const readCursorsOf = (value: Record<string, unknown>): { channel: string; cursor: string }[] => {
	const cursors = Array.isArray(value.cursors) ? value.cursors : [];

	return cursors.flatMap((entry) => {
		const cursor = entry as { channel?: unknown; cursor?: unknown };

		return typeof cursor.channel === "string" && typeof cursor.cursor === "string"
			? [{ channel: cursor.channel, cursor: cursor.cursor }]
			: [];
	});
};

const readingOwnWrites = (ctx: BaseContext): BaseContext => {
	return { ...ctx, database: { ...ctx.database, db: ctx.database.primary } };
};

export const connectPipeline = ({ ctx: shared }: Deps): (() => Promise<void>) => {
	const ctx = readingOwnWrites(shared);
	const actors = new ActorViews(ctx);
	const channels = new ChannelViews(ctx, actors);
	const communities = new CommunityViews(ctx, actors);
	const threads = new ThreadViews(ctx, channels);

	const historyChanges = createHistoryChanges((space, range) =>
		ctx.announce.historyChanged(space, range),
	);

	const reconcileDeletedCommunity = async (community: string): Promise<void> => {
		if (!(await ctx.loader.community(community))) return;

		const spaces = await communitySpaceUris(ctx.database, community);

		await purgeCommunity(ctx.database, community, spaces);

		for (const space of spaces) ctx.sync.notifySpaceDeleted(space);

		ctx.announce.communityDeleted(community);
		ctx.authzChanges.publish({ community, collection: COLLECTIONS.member });
	};

	const unsubscribeDeleted = ctx.syncEngine.on("spaceDeleted", (uri) => {
		const space = spaceContextFor(uri);

		if (!space?.community) return;

		if (isChannelSpace(space)) {
			ctx.announce.channelChanged(space.community, uri, "delete");

			return;
		}

		if (isThreadSpace(space)) {
			const frame = threadEvent("delete", space.community, { space: uri });

			ctx.announce.toCommunity(space.community, frame);
			ctx.announce.toBridges(space.community, frame);
			ctx.announce.threadDeleted(uri);

			return;
		}

		if (space.spaceType !== SPACE_TYPES.communityProfile) return;

		const community = space.community;

		void reconcileDeletedCommunity(community).catch((error) => {
			reportFailure(error, { stage: "pipeline", space: uri });
			ctx.log.warn({ community, error }, "pipeline.communityReconcileFailed");
		});
	});

	const unsubscribeFailed = ctx.syncEngine.on("failed", () => count("syncFailures"));

	const stopQueue = observe("syncQueue", () => {
		const stats = ctx.syncEngine.queueStats;

		return [
			{ value: stats.pending, attributes: { state: "pending" } },
			{ value: stats.running, attributes: { state: "running" } },
		];
	});

	const running = new Set<Promise<void>>();

	const unsubscribe = ctx.syncEngine.on("changed", (change) => {
		const { timing } = change;

		if (timing?.notifiedAt) {
			record("syncLag", Math.max(0, (timing.committedAt - timing.notifiedAt) / 1000), {
				trigger: timing.trigger,
			});
		}

		const run = handle(change)
			.catch((error) => {
				reportFailure(error, { stage: "pipeline", space: change.space });
				ctx.log.warn({ space: change.space, author: change.author, error }, "pipeline.failed");
			})
			.finally(() => running.delete(run));

		running.add(run);
	});

	const push = pushDelivery(ctx);

	const publishPingedThread = async (space: string, dids: readonly string[]): Promise<void> => {
		await Promise.all(
			dids.map((did) =>
				publishThreadToUser(ctx, threads, space, did).catch((error: unknown) =>
					ctx.log.warn({ error }, "thread.pingedPublishFailed"),
				),
			),
		);
	};

	const notifications = {
		...buildNotificationDeps(ctx),
		threadPinged: publishPingedThread,
	};

	const notificationAuthors = actors.notificationAuthors();

	const senderProfile = (profile: ProfileView): PushSenderProfile => {
		return {
			name: profile.displayName || profile.handle,
			...(profile.avatar ? { avatar: profile.avatar } : {}),
		};
	};

	const previewTextOf = (value: Record<string, unknown>): string => {
		const own = String(value.text ?? "");

		if (own.length > 0) return own;

		const forward = value.forward as { text?: unknown } | undefined;

		return String(forward?.text ?? "");
	};

	const pushAttachmentsOf = (
		message: MessageView | undefined,
		recipient: string,
	): PushAttachment[] => {
		if (!message) return [];

		const viewed = channels.forViewer(message, recipient);

		const source =
			viewed.attachments.length > 0 ? viewed.attachments : (viewed.forward?.attachments ?? []);

		return source.map((attachment) => ({
			mimeType: attachment.mimeType,
			url: attachment.url,
			...(attachment.spoiler ? { spoiler: true } : {}),
		}));
	};

	const withFullMessage = <View extends { message?: MessageView }>(
		view: View,
		message: MessageView | undefined,
		recipient: string,
	): View => {
		return view.message && message
			? {
					...view,
					message: {
						...channels.forViewer(message, recipient),
						author: view.message.author,
					},
				}
			: view;
	};

	const publishNotifications = async (
		rows: IndexedNotificationRow[],
		text: string,
		message?: MessageView,
	): Promise<void> => {
		if (rows.length === 0) return;

		const views = await hydrateNotifications(notifications, rows, notificationAuthors);
		const byId = new Map(rows.map((row) => [row.id, row]));
		const servable: ServableNotification[] = [];
		const federated: Promise<number>[] = [];
		const places = new Map<string, Promise<PushPlace>>();

		const placeOf = (space: string) => {
			const known = places.get(space);

			if (known) return known;

			const resolved = resolvePlace(notifications, space);

			places.set(space, resolved);

			return resolved;
		};

		for (const view of views) {
			const row = byId.get(view.id);

			if (!row) continue;

			const rendered = withFullMessage(view, message, row.recipient);

			ctx.announce.toUser(row.recipient, notificationEvent(rendered));

			federated.push(
				placeOf(row.space).then((place) =>
					ctx.deliveries.enqueue(row.recipient, DELIVER_NOTIFICATION, {
						recipient: row.recipient,
						notification: rendered,
						...(place.spaceName ? { spaceName: place.spaceName } : {}),
						...(place.channelName ? { channelName: place.channelName } : {}),
					}),
				),
			);

			servable.push({
				row,
				routing: {
					channel: view.channel,
					...(view.thread ? { thread: view.thread } : {}),
					sender: senderProfile(view.author),
				},
			});
		}

		void Promise.all(federated)
			.then((queued) => {
				if (queued.some((count) => count > 0)) return ctx.deliveries.run();
			})
			.catch((error: unknown) => ctx.log.warn({ error }, "federation.enqueueFailed"));

		await pushNotifications(servable, text, message);
	};

	const pushNotifications = async (
		servable: ServableNotification[],
		text: string,
		message?: MessageView,
	): Promise<void> => {
		if (servable.length === 0 || !push.enabled) return;

		const suppressed = new Map<string, Set<string>>();

		for (const space of new Set(servable.map(({ row }) => row.space))) {
			const recipients = servable.filter(({ row }) => row.space === space);

			suppressed.set(
				space,
				await pushSuppressedFor(
					notifications,
					space,
					recipients.map(({ row }) => row.recipient),
				),
			);
		}

		await Promise.all(
			servable
				.filter(({ row }) => !suppressed.get(row.space)?.has(row.recipient))
				.map(({ row, routing }) =>
					deliverNotification(
						notifications,
						push.senders,
						row,
						{ text, attachments: pushAttachmentsOf(message, row.recipient) },
						routing,
						push.options,
					).catch((error) => ctx.log.warn({ error }, "push.deliveryFailed")),
				),
		);
	};

	const pushMessageEdited = async (
		space: string,
		author: string,
		rkey: string,
		text: string,
		published?: MessageView,
	): Promise<void> => {
		if (!push.enabled) return;

		const table = ctx.database.tables.messages;

		const [[profile], [message]] = await Promise.all([
			actors.hydrate([author]).then((profiles) => [...profiles.values()]),
			ctx.database.db
				.select({
					author: table.author,
					community: table.community,
					bridged: table.bridged,
				})
				.from(table)
				.where(and(eq(table.space, space), eq(table.author, author), eq(table.rkey, rkey)))
				.limit(1),
		]);

		await deliverMessageEdited(
			notifications,
			push.senders,
			{ space, author, rkey, text },
			profile
				? (recipient) => {
						const resolved = message
							? actors.resolveMessageAuthor(message, profile, space, recipient)
							: profile;

						return senderProfile(resolved ?? profile);
					}
				: undefined,
			{
				...push.options,
				suppressed: (recipients) => pushSuppressedFor(notifications, space, recipients),
				attachmentsFor: (recipient) => pushAttachmentsOf(published, recipient),
			},
		);
	};

	const pushMessageDeleted = (
		space: string,
		author: string,
		rkey: string,
		recipients: readonly string[],
	): void => {
		if (!push.enabled) return;

		void deliverMessageDeleted(
			notifications,
			push.senders,
			{ space, author, rkey },
			recipients,
		).catch((error) => ctx.log.warn({ error }, "push.deleteFailed"));
	};

	const retractMessageNotifications = async (
		space: string,
		author: string,
		rkey: string,
	): Promise<void> => {
		const removed = await removeNotificationsForMessage(notifications, space, author, rkey);
		const recipients = [...new Set(removed.map((row) => row.recipient))];
		const seenAt = new Date().toISOString();

		await Promise.all(
			recipients.map(async (recipient) => {
				const unread = await unreadCount(notifications, recipient);

				ctx.announce.toUser(
					recipient,
					seenEvent(unread, {
						seenAt,
						channel: space,
						message: { did: author, rkey },
					}),
				);
			}),
		);

		pushMessageDeleted(space, author, rkey, recipients);
		federateRetraction(space, { did: author, rkey }, recipients);
	};

	const federateRetraction = (
		space: string,
		pointer: SpaceRecordPointer,
		recipients: readonly string[],
	): void => {
		const message = messageUriOf(space, pointer);

		if (!message || recipients.length === 0) return;

		void Promise.all(
			recipients.map((recipient) =>
				ctx.deliveries.enqueue(recipient, RETRACT, {
					recipient,
					message,
				}),
			),
		)
			.then((queued) => {
				if (queued.some((count) => count > 0)) return ctx.deliveries.run();
			})
			.catch((error: unknown) => ctx.log.warn({ error }, "federation.enqueueFailed"));
	};

	const retractHiddenMessage = async (
		space: string,
		pointer: SpaceRecordPointer,
	): Promise<void> => {
		const table = ctx.database.tables.notifications;

		const rows = await ctx.database.db
			.selectDistinct({ recipient: table.recipient })
			.from(table)
			.where(
				and(
					eq(table.space, space),
					eq(table.messageAuthor, pointer.did),
					eq(table.messageRkey, pointer.rkey),
				),
			);

		federateRetraction(
			space,
			pointer,
			rows.map((row) => row.recipient),
		);
	};

	const federateRead = async (
		did: string,
		community: string,
		cursors: readonly { channel: string; cursor: string }[],
	): Promise<void> => {
		const table = ctx.database.tables.notifications;
		let queued = 0;

		for (const { channel, cursor } of cursors) {
			const target = await resolveReadTarget(notifications, community, channel);

			if (!target) continue;

			const space = target.thread ?? target.channel;

			const covered = and(
				eq(table.recipient, did),
				eq(table.space, space),
				lte(table.messageRkey, cursor),
				isNull(table.seenAt),
			);

			const [unseen] = await ctx.database.db
				.select({ id: table.id })
				.from(table)
				.where(covered)
				.limit(1);

			if (!unseen) continue;

			const sent = await ctx.deliveries.enqueue(did, DELIVER_READ, {
				recipient: did,
				channel: target.channel,
				...(target.thread ? { thread: target.thread } : {}),
				through: cursor,
			});

			if (sent === 0) continue;

			queued += sent;

			await ctx.database.db.update(table).set({ seenAt: new Date().toISOString() }).where(covered);
		}

		if (queued > 0) await ctx.deliveries.run();
	};

	const publishMember = async (community: string, did: string): Promise<void> => {
		const member = await communities.memberOf(community, did);

		if (!member) return;

		ctx.announce.toCommunity(community, memberEvent("update", community, member));
	};

	const logDelivery = (change: RepoChange, published: number): void => {
		const timing = change.timing;

		if (published === 0 || !timing) return;

		const publishedAt = Date.now();

		const detail = {
			space: change.space,
			author: change.author,
			trigger: timing.trigger,
			messages: published,
			queueMs: timing.notifiedAt === null ? null : timing.startedAt - timing.notifiedAt,
			syncMs: timing.committedAt - timing.startedAt,
			publishMs: publishedAt - timing.committedAt,
			totalMs: timing.notifiedAt === null ? null : publishedAt - timing.notifiedAt,
		};

		if (detail.totalMs !== null && detail.totalMs > SLOW_DELIVERY_MS) {
			ctx.log.warn(detail, "sync.deliverySlow");

			return;
		}

		ctx.log.debug(detail, "sync.delivered");
	};

	const publishMessage = async (
		space: string,
		author: string,
		rkey: string,
		options: {
			announced?: boolean;
			readingSpace?: string;
		} = {},
	): Promise<MessageView | undefined> => {
		const key = { author, rkey };
		const place = options.readingSpace ?? space;
		let late: { target: LatePreviewTarget; unresolved: string[] } | undefined;

		const message = await channels.message(space, null, key, place, {
			embedWaitMs: 0,
			onLatePreviews: (target, unresolved) => {
				late = { target, unresolved };
			},
		});

		if (!message) return undefined;

		if (!options.announced) {
			ctx.announce.message(place, message.updatedAt ? "update" : "create", message);
		}

		if (late) {
			republishWhenPreviewsSettle(
				ctx,
				channels,
				(target, enriched) => ctx.announce.message(target, "update", enriched),
				late.target,
				late.unresolved,
			);
		}

		return message;
	};

	const publishThread = async (
		space: string,
		community: string,
		event: "create" | "update",
	): Promise<void> => {
		ctx.announce.thread({
			community,
			space,
			event,
			whenHidden: "skip",
			bridges: true,
		});
	};

	const reopenOnPost = async (space: string, community: string, postedAt: string) => {
		const row = await threads.row(space);

		if (!row?.closedAt || postedAt <= row.closedAt) return;

		await reopenThread(ctx, row);
		await publishThread(space, community, "update");
	};

	const publishThreadActivity = async (space: string, community: string): Promise<void> => {
		ctx.announce.thread({
			community,
			space,
			event: "activity",
			whenHidden: "skip",
			bridges: false,
		});
	};

	const publishReadCursors = async (did: string, community: string): Promise<void> => {
		const table = ctx.database.tables.readCursors;

		const rows = await ctx.database.db
			.select({ channel: table.channel, cursor: table.cursor })
			.from(table)
			.where(and(eq(table.did, did), eq(table.community, community)));

		if (rows.length > 0) ctx.announce.toUser(did, readCursorEvent(community, rows));
	};

	const publishEmojiLibrary = async (did: string, puts: RepoChange["puts"]): Promise<void> => {
		const owners = new Set(
			puts.flatMap((put) => {
				if (put.collection !== COLLECTIONS.emojiFollow) return [];

				const owner = emojiSubjectOwner(String(put.value.subject ?? ""));

				return owner && owner !== did ? [owner] : [];
			}),
		);

		for (const owner of owners) {
			await ensureEmojiTracked(ctx, owner).catch((error: unknown) =>
				ctx.log.debug({ err: error, owner }, "emoji.ownerUnreachable"),
			);
		}

		await announceLibrary(ctx, did).catch((error: unknown) =>
			ctx.log.warn({ err: error, did }, "emoji.libraryAnnounceFailed"),
		);
	};

	const handle = async (change: RepoChange): Promise<void> => {
		const space = spaceContextFor(change.space);

		if (!space) return;

		if (isPersonalSpace(space)) {
			ctx.announce.toUser(
				space.authority,
				preferencesEvent(await loadPreferences(ctx, space.authority)),
			);

			for (const put of change.puts) {
				if (put.collection === COLLECTIONS.channelRead) {
					await publishReadCursors(space.authority, put.rkey);
					push.readMoved(space.authority, put.rkey, readCursorsOf(put.value));

					void federateRead(space.authority, put.rkey, readCursorsOf(put.value)).catch(
						(error: unknown) => ctx.log.warn({ error }, "federation.readFailed"),
					);
				}
			}

			const follows = [...change.puts, ...change.deletes].filter(
				(entry) => entry.collection === COLLECTIONS.emojiFollow,
			);

			if (follows.length > 0) await publishEmojiLibrary(space.authority, change.puts);

			return;
		}

		if (
			space.community &&
			isThreadSpace(space) &&
			[...change.puts, ...change.deletes].some(
				(entry) => entry.collection === COLLECTIONS.threadFollow,
			)
		) {
			await publishThreadToUser(ctx, threads, change.space, change.author);
		}

		for (const entry of change.deletes) {
			if (entry.collection === COLLECTIONS.message) {
				if (!announcedByBridgeRoute(change, entry.previous)) {
					ctx.announce.toChannel(change.space, messageDeleted(change, entry.rkey));
				}

				void retractMessageNotifications(change.space, change.author, entry.rkey).catch((error) =>
					ctx.log.warn({ error }, "notifications.retractFailed"),
				);
			}

			if (
				entry.collection === COLLECTIONS.reaction &&
				entry.previous &&
				!announcedByBridgeRoute(change, entry.previous)
			) {
				ctx.announce.toChannel(
					change.space,
					reactionFrame("delete", change, entry.previous, entry.rkey),
				);
			}

			if (space.community && entry.collection === COLLECTIONS.channel) {
				ctx.announce.channelChanged(space.community, change.space, "delete");
			}

			if (space.community && entry.collection === COLLECTIONS.thread) {
				const frame = threadEvent("delete", space.community, {
					space: change.space,
				});

				ctx.announce.toCommunity(space.community, frame);
				ctx.announce.toBridges(space.community, frame);
			}

			if (space.community && entry.collection === COLLECTIONS.category) {
				ctx.announce.toCommunity(
					space.community,
					categoryEvent("delete", space.community, entry.rkey),
				);
			}

			if (space.community && entry.collection === COLLECTIONS.role) {
				ctx.announce.toCommunity(space.community, roleEvent("delete", space.community, entry.rkey));
			}

			if (space.community && entry.collection === COLLECTIONS.member) {
				ctx.announce.toCommunity(space.community, memberGoneEvent(space.community, entry.rkey));
			}
		}

		let publishedMessages = 0;

		for (const put of change.puts) {
			if (put.replayed) continue;

			if (put.collection === COLLECTIONS.message && space.community) {
				const refusal = messageTimeRefusal(
					ctx.projections,
					{ space, author: change.author, rkey: put.rkey, rev: put.rev },
					{
						createdAt: String(put.value.createdAt ?? ""),
						bridged: put.value.bridged as { imported?: boolean } | undefined,
					},
				);

				if (refusal) continue;

				const imported =
					(put.value.bridged as { imported?: unknown } | undefined)?.imported === true;

				const backdated =
					put.recovered === true && recoveredLongAgo(ctx.projections.now(), put.rkey);

				if (imported) {
					if (!backdated) historyChanges.add(change.space, put.rkey);

					continue;
				}

				const published = await publishMessage(change.space, change.author, put.rkey, {
					announced: backdated || announcedByBridgeRoute(change, put.value),
				});

				publishedMessages += 1;

				if (backdated) continue;

				const wasEdited = published ? Boolean(published.updatedAt) : Boolean(put.value.updatedAt);

				if (published?.placement && !wasEdited) {
					void recordPlacement(ctx, {
						community: space.community,
						space: change.space,
						author: change.author,
						rkey: put.rkey,
						placement: published.placement,
					}).catch((error: unknown) => ctx.log.warn({ err: error }, "placement.recordFailed"));
				}

				if (isThreadSpace(space)) {
					if (!wasEdited) {
						await reopenOnPost(change.space, space.community, String(put.value.createdAt ?? ""));
					}

					await publishThreadActivity(change.space, space.community);
				}

				const parent = messagePointerOf(change.space, put.value.parentUri, put.value.parent);
				const community = space.community;
				const text = previewTextOf(put.value);

				const edited = wasEdited
					? pushMessageEdited(change.space, change.author, put.rkey, text, published).catch(
							(error) => ctx.log.warn({ error }, "push.editFailed"),
						)
					: Promise.resolve();

				void edited
					.then(() =>
						indexMessage(notifications, {
							space: change.space,
							community,
							author: change.author,
							rkey: put.rkey,
							placement: published?.placement,
							facets: (put.value.facets as unknown[] | undefined) ?? null,
							parentAuthor: parent?.did ?? null,
							parentRkey: parent?.rkey ?? null,
							edited: wasEdited,
						}),
					)
					.then((rows) => publishNotifications(rows, text, published))
					.catch((error) => ctx.log.warn({ error }, "notifications.indexFailed"));
			}

			if (put.collection === COLLECTIONS.reaction && !announcedByBridgeRoute(change, put.value)) {
				ctx.announce.toChannel(change.space, reactionFrame("create", change, put.value, put.rkey));
			}

			if (put.collection === COLLECTIONS.label) {
				const value = put.value as LabelValue;

				const { did, collection, rkey } = value.subject ?? {};

				if (did && collection && rkey && value.val) {
					await announceLabels(
						ctx,
						{
							event: value.neg ? "negate" : "create",
							space: change.space,
							src: change.author,
							val: value.val,
						},
						[{ did, collection, rkey }],
					);
				}

				if (
					!value.neg &&
					value.val === LABEL_VALUES.hidden &&
					collection === COLLECTIONS.message &&
					did &&
					rkey
				) {
					void retractHiddenMessage(change.space, { did, rkey }).catch((error: unknown) =>
						ctx.log.warn({ error }, "federation.retractFailed"),
					);
				}

				if (
					value.neg &&
					value.val === LABEL_VALUES.hidden &&
					collection === COLLECTIONS.message &&
					did &&
					rkey
				) {
					await publishMessage(change.space, did, rkey, {
						readingSpace: await messagePlace(ctx, change.space, { did, rkey }),
					});
				}
			}

			if (space.community && put.collection === COLLECTIONS.channel) {
				ctx.announce.channelChanged(space.community, change.space, "update");
			}

			if (space.community && put.collection === COLLECTIONS.thread) {
				await publishThread(change.space, space.community, "update");
			}

			if (space.community && put.collection === COLLECTIONS.category) {
				ctx.announce.toCommunity(
					space.community,
					categoryEvent("update", space.community, put.rkey),
				);
			}

			if (space.community && put.collection === COLLECTIONS.community) {
				ctx.announce.toCommunity(space.community, communityEvent("update", space.community));
			}

			if (space.community && put.collection === COLLECTIONS.communitySettings) {
				ctx.announce.toCommunity(space.community, communityEvent("update", space.community));
			}

			if (space.community && put.collection === COLLECTIONS.role) {
				ctx.announce.toCommunity(space.community, roleEvent("update", space.community, put.rkey));
			}

			if (space.community && put.collection === COLLECTIONS.member) {
				await publishMember(space.community, put.rkey);
			}
		}

		logDelivery(change, publishedMessages);
	};

	return async () => {
		unsubscribe();
		unsubscribeDeleted();
		unsubscribeFailed();
		stopQueue();
		push.close();
		historyChanges.close();
		await Promise.all(running);
	};
};
