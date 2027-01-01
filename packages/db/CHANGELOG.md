# @colibri-social/appview-db

## 0.29.14

### Patch Changes

- 71830b3: Fixes an error when the same reaction is stored twice at the same moment

## 0.29.13

### Patch Changes

- 4af5fc5: Mentioning or replying to someone in a thread keeps them added, and moving a thread keeps its bridge link and removes it for people who can't read the new channel

## 0.29.12

### Patch Changes

- 35c1d7c: Remember confirmed community host records across restarts
- 425f7d8: Fix notifications failing or going missing in large communities
- 1b35d57: Update dependencies to their latest minor and patch versions

## 0.29.11

### Patch Changes

- 1595430: Size read replica pool per-node with `DATABASE_READ_MAX_CONNECTIONS`, 60 connections by default

## 0.29.10

### Patch Changes

- ebbe365: Nodes keep idle database connections open for five minutes
- ebbe365: The `/health` check now reads from the node's own database
- d99a6c3: Nodes report how many database connections each pool holds and how many requests wait for one, as `colibri_db_pool_clients`.
  
  Slow request traces in Sentry show the database queries and outgoing HTTP calls inside them.

## 0.29.9

### Patch Changes

- a67087c: Adds `emojiPackOrder` to the `social.colibri.beta.actor.settings` record, `putSettings` and the preferences view. It holds the user's own and followed emoji packs in their preferred order, as pack URIs. It defaults to an empty list.
- 8b7ff3e: Read positions are stored per Space. Two Spaces with channels or threads that share a key, such as a legacy community migrated twice, no longer share one read position, and deleting one of them no longer clears the other's.
- d9d9092: Improves bridge import tier handling so small Discord servers still get longer history imports. In `@colibri-social/bridge-core`, `historyHorizon` replaces the connector's `countHistory`, and `HistoryCapOptions` takes `tiers` and `memberDays` instead of `days`.

## 0.29.8

### Patch Changes

- 4ecb498: Sub nodes answer a write they pass on to the main node only once their read replica has replayed it, for up to 2 seconds. The next read on the same node then sees the write. A newly created Space no longer shows `CommunityNotFound` in its channel list.
- 350e223: Messages read in the order their Space's host received them. A reply always sits below the message it answers, even when the sender's clock runs behind. Moved messages show up at the bottom of the channel they were moved to and return to their old position when moved back. Replies to a moved message show the message they answer. The Space's host records each message's position in the Space, so another AppView rebuilds the same order. Message views carry the position as `placement`, and read cursors and unread counts follow it.
- 350e223: Client preferences can hold a time format (auto, 12-hour or 24-hour) and a date format (auto, ISO 8601, day first or month first). The AppView stores both and returns them with the rest of the user's preferences.
- 13bb1f1: Creating a Space on your own account finishes faster. Cluster locks reuse pooled database connections, so each call to the account's server no longer opens two new connections to the primary database. Successful adoptions log `hostSignIn.adopted` with their duration.

## 0.29.7

### Patch Changes

- 5fb04b5: Messages and reactions now have rate limits per channel, per Space and across the network, over 1 second, 10 seconds, 30 seconds, 1 minute and 1 hour. A record over a limit isn't shown to anyone. Sending through the AppView answers `RateLimitExceeded` with a `retry-after` header, and the author's own connections get a `rateLimited` frame for a record written straight to their PDS. Clients get the limit table in a `rateLimits` frame on connect and from `social.colibri.beta.server.getRateLimits`.
- 83867dc: A message or reaction refused because its author lacks the permission to post, react or attach stays refused.

## 0.29.6

### Patch Changes

- 6027aee: Editing a message no longer pings anyone it already notified. Each recipient gets at most one ping per message, including edits written straight to the PDS without `updatedAt`, mentions of someone who was watching the channel when the message arrived, and edits made after the original notification was pruned.

## 0.29.5

### Patch Changes

- 01376c9: Bridges report which rooms they lack permissions in, and why a history import failed when the bridge can't see a room or read its earlier messages. The Discord bridge checks the View Channel and Read Message History permissions before importing, refreshes its room list when a role changes, and resumes the import once the permissions are fixed.
- 54ea518: Client preferences store a reduce motion choice (system, on or off). The GIF autoplay and loop limit settings cover every animated image, including custom emoji, avatars, banners and role badges.

## 0.29.4

### Patch Changes

- e152048: Spaces have a `handleChip` setting that picks which handle the Space header shows below its banner: the owner's handle (`owner`, the default), the Space host account's handle (`host`), or none (`none`). `community.update` sets it, and the community view returns it when it isn't `owner`
- 1ca6e26: Adds `doubleTapReactionCustomEmoji` to `social.colibri.beta.actor.defs#controls`, an AT URI for the custom emoji a double tap reacts with. The AppView stores it with the rest of a user's client preferences and returns it from `getPreferences`.
- 0008f3a: Client preferences can store whether joining a Space with more than 75 members sets its notifications to mentions and replies. The setting syncs across devices like the other client preferences.
- dc4504c: Removes unused dependencies and dead code
- 36d5dd7: Client preferences can carry an `errorReports` setting, so turning off crash and error reports on one device applies to every device signed in to the same account.
- 85dcb40: Owners of a Space hosted on their own PDS can give the AppView that server's rate limit bypass key (`PDS_RATE_LIMIT_BYPASS_KEY`). The AppView checks the key against the server before it stores it, then sends it only to that server and only on calls for that Space. Bridges, history imports and sync for the Space then skip the server's rate limits. History imports for these Spaces run at up to 25 messages per second with bursts of 1,000, configurable with `BRIDGE_IMPORT_RATE_WITH_KEY` and `BRIDGE_IMPORT_BURST_WITH_KEY`. When the server stops accepting the key, the AppView marks it as stopped working and stops sending it. Hosting details show the key's state without revealing the key.
- ca427b5: History imports that wait for another import in the same Space now show as queued, and finished imports no longer wait in line. Progress of imports that admins replaced or unlinked is cleared, so it no longer counts as stalled. Bridges import up to 5 messages per second per Space with bursts of 250, configurable with `BRIDGE_IMPORT_RATE` and `BRIDGE_IMPORT_BURST`.

## 0.29.3

### Patch Changes

- eae0f34: New accounts get notifications for mentions and replies only. People who already have a notification setting keep it.

## 0.29.2

### Patch Changes

- 0a78188: Invitations accept an optional `skipApproval` flag. Redeeming an invitation with the flag admits the user directly, even when the community requires approval to join. `createInvitation` needs the `approval.manage` permission to set it, and `invitationView` returns it.

## 0.29.1

### Patch Changes

- b1d071c: Signing in to a Space host account started from the desktop or mobile app returns to the app when the sign-in ends.

## 0.29.0

### Minor Changes

- f0b4a91: Users can choose to show only one listening activity at a time. When they pick teal.fm, Rocksky or atradio, others see that app's activity while it's live and the newest other one when it isn't

### Patch Changes

- 3ebf0f6: The AppView joins every user to the Space set in `DEFAULT_COMMUNITY_DID` on their first signed-in request, whichever client they use and however they created their profile. A user who leaves that Space stays out.

## 0.28.2

### Patch Changes

- 96fab4c: Fixes the AppView crashing when Postgres closes an idle pooled connection, for example during a database restart or failover. The pool now drops the connection and logs `database.idleClientLost`.

## 0.28.1

### Patch Changes

- db99a15: Fixes a main node hanging when Jetstream writes outpace its database. Jetstream now processes at most 8 events at a time and stops reading from the socket until one finishes. A paused socket no longer counts as idle.
  
  Postgres pools give up on a query after waiting 10 seconds for a connection. A query that waits longer fails with an error.
  
  While the main node's database watch reports the primary as down, `/cluster/ping` and writes forwarded from sub nodes answer 503 `DatabaseUnavailable`. Sub nodes queue those writes for up to `WRITE_QUEUE_SECONDS`.
  
  A rollout hands the main role to the failover node only when the failover node holds the Postgres primary. Otherwise it restarts the main node in place, and sub nodes queue writes during the restart.

## 0.28.0

### Minor Changes

- caa3ad8: Accept requests another AppView forwards on a user's behalf. The forwarding AppView signs a service JWT as itself and names the user in the `colibri-acting-for` header. The request goes through only when the user's `social.colibri.beta.actor.appview` record lists that AppView, the AppView isn't blocked, and it stays under `FEDERATION_PEER_RATE` and `FEDERATION_PEER_BURST`. `FEDERATION_ENABLED=false` refuses all of them with `FederationDisabled` and drops `federation` from `describeServer`. `colibri-admin federation block|unblock|list` manages the blocklist
- 1a258d1: Add the federation tables `federation_peers`, `actor_appviews` and `space_hosts`, and the `origin_appview` and `view` columns on `notifications` for notifications another AppView delivers
- 8e55a30: Delivers notifications to the other AppViews a user declared:
  
  - When a message notifies someone, the managing AppView queues a `federation.deliverNotification` call for each AppView in the recipient's `actor.appview` record other than itself. The call carries the rendered notification plus the Space and channel names for the push banner. `deliverNotification` has new optional `spaceName` and `channelName` inputs.
  - The main node sends queued deliveries right away and checks the queue every 15 seconds. A failed delivery is tried again after 30 seconds, 2, 10 and 30 minutes, then hourly. Deliveries still undelivered after 24 hours are dropped, as are deliveries the other AppView refuses for good. They live in the new `federation_deliveries` table, added by migration 0050.
  - The receiving AppView accepts a delivery when the caller manages the notification's Space and the recipient declared the receiving AppView. Blocked peers and the per-peer rate limit apply. It stores the notification with its view, sends it to the user's sockets, counts it toward the badge and pushes it. A repeated delivery for the same message is ignored.
  - `listNotifications` serves a delivered notification from its stored view.
- 01dc960: `actor.grantSpaceAccess` takes an optional `community`, which sends the grant to the AppView that manages that community. The new `remote_spaces` table holds the user's `actor.remoteSpace` records, and `actor.listCommunities` lists those communities next to local ones in the stored order. Communities whose AppView doesn't answer within 3 seconds come back in `unavailable`

### Patch Changes

- 858fcd1: Tighten federation between AppViews:
  
  - `deliverNotification`, `deliverRead` and `retract` answer `NotJoined` when the recipient has no `remote_spaces` row for the community, and `deliverNotification` refuses a channel or thread outside the notification's community. A failed host or declaration lookup answers `UpstreamFailure` with a 502.
  - A delivered notification is dropped when the recipient blocked its author or muted the author, community, channel or thread. Listing delivered notifications applies the recipient's blocks.
  - A `colibri-acting-for` request is only accepted on forwarded methods and `polyfill.beginMigration`. Other methods answer `ActingForNotAllowed`.
  - Forwards and deliveries refuse endpoints on private, loopback, link-local or unique-local addresses outside development and test. An oversized or interrupted answer counts as unreachable and the router answers 502.
  - With `FEDERATION_ENABLED=false`, the router decides from the local `communities` table alone. Personal spaces never trigger a host lookup.
  - Deliveries retry `NotDeclared` and `NotJoined`, and each queued row is claimed before it's sent, so two runners never send the same row. A failed declared AppViews lookup is cached as empty for a minute.
  - Checks against this AppView's DID accept every alias in `APPVIEW_DID_ALIASES`.
  - Migration 0051 removes duplicate notifications, keeping the earliest, and adds a unique index on `notifications (recipient, space, message_author, message_rkey)`. Inserts into `notifications` ignore conflicts.
- 56371fd: Add per-group sound volumes and keep polyfilled blobs readable while the main node drains:
  
  - `social.colibri.beta.actor.clientPreferences` and `actor.defs#clientPreferences` have a `soundVolumes` object (`actor.defs#soundVolumes`) with a volume in percent for the `ping`, `presence`, `mic` and `video` sound groups. The AppView stores and returns it with the other client preferences.
  - Every node reads and writes SeaweedFS directly at `POLYFILL_S3_CLUSTER_ENDPOINT` and falls back to reading through the main node when SeaweedFS can't be reached. The SeaweedFS bucket, region, keys and path style setting are shared cluster config, so a failover node holding the main role serves blobs, accepts uploads and sweeps unreferenced blobs.
- a48d881: Resolve which AppView manages a community from its `community.host` record, with a 10 minute cache in `space_hosts` and a 1 minute cache for communities without one. `IdentityResolver.serviceEndpointFor` reads a service endpoint from a DID document. The federation tables are now part of the exported schema

## 0.27.1

### Patch Changes

- dae5858: Stop the main-node jobs on a node that hands the main role back before they finish starting, and stop Space sync when a node gives up the main role. Park PDS hosts that keep rejecting Space sync or no longer resolve until they send a write notice again, and list or unpark them with `colibri-admin hosts parked` and `colibri-admin hosts unpark`.

## 0.27.0

### Minor Changes

- 5cb9f7b: Add `colibri-admin network down` and `network up` to park and restart every node at once, and `colibri-admin db wipe` to empty the AppView data and the polyfill bucket while the network is down. The main node keeps the main role while parked and stops Jetstream and its background jobs.

## 0.26.1

### Patch Changes

- dbd18da: Move to the `0.0.0-spaces-alpha-20261124235736` atproto packages, which address spaces as `at:space/{did}/{type}/{skey}`, drop the `legacySpaceUris` feature and `LEGACY_SPACE_URIS`, rewrite stored `at://{did}/space/...` URIs to the new form, and keep indexing records that still embed the old form

## 0.26.0

### Minor Changes

- 0d28440: Bridges that set up rooms with commands, such as Lightning, can connect to a community without a pairing code. `social.colibri.beta.bridge.install` takes a community and the bridge's handle or DID and writes a registration with platform `external`, the community DID as its remote space, and no linked or open channels. It answers `BridgeNotFound` when the handle or DID doesn't resolve and `AlreadyRegistered` when the bridge is already installed.
  
  Registrations gain an optional `channels` list of open channels, set through `bridge.update`. A bridge may read, subscribe to and post in an open channel and in its unrestricted threads without a room on the other service. `links` keep working as before.
  
  `social.colibri.beta.bridge.listChannels` lists a community's text channels that every member can read to the bridge holding the registration, with `viewer.canRead` and `viewer.canPost` set for the channels open to it. `permissionBridge` includes it, and `permissionCommunity` includes `bridge.install`. In `@colibri-social/bridge-core`, `ColibriClient.listChannels` calls it and `BridgeContext` gains `channels(community, registration)`.
  
  A bridge-core connector that implements `receiveChannelMessage` hears every new message in the open channels of its enabled registrations, as `OpenChannelMessage` with the author and the text as markdown. It skips edits, imported history and the bridge's own posts. `BridgeContext.reply()` posts in an open channel under a remote author's name, optionally as a reply to a message, and returns the new record key.

## 0.25.2

### Patch Changes

- 6cf84e8: Add the `message.react` channel permission. It controls adding and removing reactions apart from `message.send`, so members can react in channels where they can't post. Every member holds it by default, existing Spaces get it on their default role, and channel and category overrides can allow or deny it. Reacting in a voice channel's chat also needs `voice.chat`. A channel's legacy posting allow list applies to reactions too. Projection admission checks each collection in a change on its own.
  
  Unfurl Klipy GIF page links through the Klipy items API. `embed.defs#gifView` gains optional `videoUrl` and `mimeType` fields for GIFs served as video, and saved GIF favorites keep both fields.

## 0.25.1

### Patch Changes

- c35ee92: Report a failed migration count to the caller, and count zero only when the migrations table doesn't exist yet

## 0.25.0

### Minor Changes

- 919ce39: Adds `colibri-admin db status`, runs safety checks before `db switchover` and `db failback`, and waits until the old primary streams again. Commands that interrupt clients or delete data describe what they do and ask for confirmation, with `--yes` and `--confirm <node id>` for runs without a terminal. Nodes report their `DATABASE_URL` hosts in the heartbeat
- e7543ed: Adds per-category and per-channel permission overrides for roles and single members. Each override sets a channel permission to Allow or Deny, and anything it leaves out inherits.
  
  The AppView resolves a permission in a channel in this order:
  
  - The member's own override wins.
  - Otherwise the highest role the member holds that sets the permission decides it. The default role ranks lowest.
  - A channel that leaves the permission open falls back to its category, then to the member's role permissions.
  
  Seeing and posting are now permissions: `channel.view`, `message.send` and `voice.connect`. Without `channel.view` a member has no other permission in that channel. Owners and holders of the owner role still get everything.
  
  Permission changes reach connected clients right away. The event socket sends each affected viewer a `channelEvent` update carrying their new `channelView`, and the voice socket mutes, closes producers or disconnects members who lose `voice.speak`, a sharing permission, `voice.connect` or `channel.view`. A member moved into a hidden voice channel keeps their voice permissions there. Notifications now check `channel.view` and `voice.chat` for every recipient.
  
  At startup the Members role gains `channel.view`, `message.send` and `voice.connect` once, and every category, channel and role record is rewritten from the old audience fields to overrides. Until a Space is rewritten, the AppView keeps honoring the old fields and grants the three new permissions to every member.
  
  Lexicons:
  - New `social.colibri.beta.defs#permissionOverride` with `role` or `member`, `allow` and `deny`.
  - `permissionOverrides` on the `channel` and `category` records, the `channel.create`, `channel.update`, `category.create` and `category.update` inputs, and `channelView` and `categoryView`. Setting overrides needs `role.manage`, a permission you hold for every changed key, and a target role below your own.
  - `ownerOnly`, `allowedRoles`, `allowedMembers`, `visibleToRoles` and `visibleToMembers` are gone from those inputs and views. On the records they are deprecated.
  - `channelOverrides` is gone from `roleView` and `role.update`, and deprecated on the `role` record.
  - New permissions `channel.view`, `message.send` and `voice.connect`, plus `CHANNEL_PERMISSIONS` and `normalizePermissionOverrides`.
  
  `@colibri-social/community` adds `healPermissionOverrides`, `legacyToOverrides`, `isPrivateScope` and `BASELINE_PERMISSIONS`. `has` takes a `ChannelState` instead of a channel key. `@colibri-social/appview-db` adds a `permission_overrides` column to `channels` and `categories`.
- 61e8260: Hosts the space repos of accounts whose PDS can't serve spaces, and hands them back once it can.
  
  - `social.colibri.beta.polyfill.getStatus` reports where an account's repos live and whether its PDS serves spaces. It checks the PDS through the service descriptor first and a probe second, caching a yes for 24 hours and a no for an hour. An account whose PDS lacks spaces is hosted from its first status check or write.
  - `social.colibri.beta.polyfill.applyWrites` authorizes a write the way the space authority would, stores it, projects it, and emits the same live events as a synced write. A repo on the account's PDS gets `RepoNotHosted`.
  - `social.colibri.beta.polyfill.getRecord` and `listRecords` read the account's hosted records.
  - `social.colibri.beta.polyfill.beginMigration`, `listForMigration` and `completeMigration` move each repo to the PDS. Completion reads the PDS copy with MAC verification and compares its set hash with the hosted copy. A match hands the repo to the sync engine with its cursor in place. A mismatch keeps the repo hosted and lists the records that differ.
  - An account whose sync fails because its PDS dropped spaces is hosted again once a fresh check confirms it.
  - The uploadBlob and getBlob routes are registered, writes mark the blobs they reference, and the blob sweeper runs on main nodes.
  
  `@colibri-social/appview-db` adds the `polyfill_actors`, `polyfill_repos`, `polyfill_pds_support` and `polyfill_blobs` tables.
  
  `@colibri-social/space-sync` skips repos the AppView hosts in sweeps and write hints, reports members whose PDS lacks spaces through `SyncStore.spacesUnsupported`, and adds `SpaceSyncEngine.publish`, `fetchVerifiedRepo` and `recordCid`.
  
  `@colibri-social/projections` accepts a message whose record key is more than a day older than its commit when the AppView already holds it.
- 6c5818a: Adds `recordExplorer` to `social.colibri.beta.actor.clientPreferences` and `social.colibri.beta.actor.defs#clientPreferences`. It names the site developer mode links open in, `pdsls` or `atprotoAt`, and the AppView stores and returns it with the other client preferences.

## 0.24.0

### Minor Changes

- 3b3b2b7: Moves Spaces support to the November 12, 2026 alpha (`0.0.0-spaces-alpha-20261112204144`). PDSes on the November 5 alpha can't talk to this release.
  
  The AppView now serves three new protocol methods and drops the old ones:
  
  - `com.atproto.managedspace.checkAccess` replaces `checkUserAccess`. It answers `read` and `write` together, and answers both as `false` when the request names no repo.
  - `com.atproto.space.confirmRegistration` echoes the challenge when the token is the one the AppView issued for that space.
  - `com.atproto.space.notifySpaceUpdate` replaces `notifyWrite` and `notifySpaceDeleted`. It authenticates with the per-space token in the body and rejects any other token with `InvalidRequest`. A deletion notice only drops the space once reauthorizing answers `SpaceDeleted`.
  
  The sync engine registers for notifications through `authorizeSpaceSync` and reauthorizes every space before its credential expires. A writer the space host lists as removed is dropped. A repo whose host answers `RepoNotFound` is kept as an empty repo.
  
  `notify_registrations` stores a stable random token per space in place of the service ID. The migration drops existing registrations, and the AppView registers again on its next authorization.
  
  Lexicons:
  - The vendored `com.atproto.space`, `memberspace`, `managedspace` and `personalspace` lexicons follow atproto `d4def6e9`.
  - The eight `social.colibri.beta` space types name themselves with `title` in place of `name`.
  
  `@colibri-social/space`:
  - `SpaceClient.listWriters` and `allWriters` replace `listRepos` and `allRepos`, and return `repoWrite` and `repoRemoved` entries. `registerNotify` and `unregisterNotify` are gone.
  - `SpaceCredentials` takes a `notify` provider, reports `spaceRev`, and adds `reauthorize`. `AccountNotAuthorized` counts as a refusal. `RegistrationNotConfirmed` and `UpstreamFailure` count as upstream failures.
  - MACs use `Accept-Signature` and HTTP Message Signatures. `MacProof` carries `keyShare`, `sharedSecret` and the response `headers`.
  - `PdsClient.putMembers` and `removeMembers` replace `putMember` and `removeMember`. `createSpace`, `getSpace` and `listSpaces` return `space` in place of `uri`.
  
  `@colibri-social/identity`:
  - `IdentityResolver` takes an optional `fetch`. The alpha `@atproto/identity` resolves through an SSRF-protected fetch that refuses `http:` and private addresses, so the AppView passes the platform fetch outside production and whenever `PLC_URL` is plain `http:`. `DidDocumentSpaceHostResolver` in `@colibri-social/space` takes the same option.
  
  `@colibri-social/space-sync`:
  - `SpaceSyncEngine` drops the `syncerService` option and adds `notifyRepoRemoved`, `confirmSpaceDeleted` and `renewLapsedRegistration`.
- 4bcbcf0: Moderators with `voice.moderate` in the destination can move a member into a voice channel that member can't see. The member joins the call there, without access to its text chat. Access ends when they leave, disconnect or join another channel, so they can't rejoin on their own. `social.colibri.beta.voice.moderate` no longer returns `DestinationForbidden`.
  
  `@colibri-social/appview-db` adds the `voice_move_grants` table.

### Patch Changes

- bc5e956: Skips schema migrations at startup while the database is read-only, so a main node whose Postgres is fenced or rebuilding as a replica starts instead of crashing. A node runs the migrations when it takes the main role. `@colibri-social/appview-db` exports `acceptsWrites`

## 0.23.1

### Patch Changes

- 7447c85: Show where each node runs on the status page. Nodes have an optional location, set with `colibri-admin node add --location "Helsinki, Finland"` or `colibri-admin node location <id> [<text>]`, and listed by `node list`. Status page monitors use it as their name and fall back to the node ID. A changed location renames the monitor in place, so its uptime history stays. Region groups are titled by area (Europe, North America, South America, Asia, Oceania, Middle East, Africa) in that order, after the API. Adds a `location` column to `nodes` and `node_join_tokens`.

## 0.23.0

### Minor Changes

- aadf535: Copy a libSQL database into Postgres.
  
  - `colibri-admin db copy --from <libSQL url> --to <Postgres url> [--truncate]` applies the Postgres migrations, then copies every table in batches. JSON columns become `jsonb` and flags become booleans through the shared schema. It checks the row count of every table, and exits with 1 when the counts differ or it refuses to run.
  - It refuses a libSQL database that isn't on the current migrations, and a Postgres database that already has rows unless `--truncate` is passed.
  - `@colibri-social/appview-db` exports `appliedMigrations` and `knownMigrations`.
- 75c544f: Share live events, authorization changes and presence across AppView nodes.
  
  - Every announcement goes through an event bus. On SQLite it stays in memory. On Postgres it uses `LISTEN/NOTIFY` on the primary, in publish order, and payloads over the notify limit travel through `event_payloads`, which the main node clears after 10 minutes.
  - Per-viewer frames travel as recipes. A message carries its rendered view and each node signs it for its own viewers. A thread event names the thread, and each node renders it with the viewer's permissions after its replica has caught up to the publisher's WAL position (up to 2 seconds).
  - `Announcer` drops `toCommunityViewers` and closure frames for `message`, `thread` and `toTopics`. `toBridges` takes a frame.
  - Authorization changes reach every node, so a socket on any node loses a channel it may no longer read.
  - Presence counts sockets on every node. A user stays online while any node holds a fresh socket for them, and the main node sets users offline once no node has one.
  - Each process claims a unique notification clock ID through a Postgres advisory lock, so two writers never mint the same notification ID. `@colibri-social/notifications` exports `setClockId` and `CLOCK_IDS`.
  - `Database.waitForReplay()` waits for a read replica to reach a WAL position. `TestDatabase` exposes its `url`.
- 1205701: Fail the Postgres primary over to the failover node automatically and fence the old one.
  
  - `DATABASE_URL` can list several hosts. `@colibri-social/appview-db` connects to the one that accepts writes and has the highest epoch in `cluster_state`, rechecks every 10 seconds, and moves on read-only and connection errors. Advisory locks and the event bus follow it. It exports `FollowingPool`, `parsePostgresUrl`, `formatPostgresUrl`, `hostUrls`, `probeHost`, `pickPrimary` and `resolvePrimaryUrl`.
  - Every clustered node serves `GET /cluster/alive` on `CLUSTER_PORT` with the time it lost the primary. The failover node promotes its local Postgres (`LOCAL_POSTGRES_URL`, or `DATABASE_READ_URL`) once the primary has been unreachable for `FAILOVER_AFTER_SECONDS` (default 60) for it and for more than half of the nodes without the `main` or `failover` role. Promotion raises the epoch and creates replication slots for the other nodes. Without a witness node it doesn't promote on its own.
  - A writable Postgres with a lower epoch than the primary is fenced: it turns read-only and drops its client and replication connections. Nodes with the SSH key rebuild their own fenced Postgres with `rejoin-replica`, and the main node rebuilds other main and failover nodes.
  - `colibri-admin db failback [<node>]` moves the primary back to a node with the `main` role in a planned switchover. `colibri-admin db promote` promotes a failover node's Postgres by hand.
  - Replicas take a list of primary hosts in `PRIMARY_HOST` and stream with `target_session_attrs=read-write`. The main node's Postgres in `docker-compose.scaled.yml` uses the same entrypoint, so it can be rebuilt as a replica. Its AppView takes `DATABASE_URL` from `.env` when set.
  - Provisioning a failover node runs the new `database-hosts` playbook on every node. `rejoin-replica` takes `primary_hosts` and runs detached on the node that starts it.
- 573ec8e: Register AppView nodes and link them to the main node.
  
  - An AppView with `NODE_ID` set is a cluster node. It registers itself in `nodes` with its region, roles, `NODE_PUBLIC_URL` and `NODE_TAILNET_URL`, heartbeats every 15 seconds with its connection and call counts, and is marked `draining` and then `down` when it stops.
  - Nodes with the `main` or `failover` role listen on `CLUSTER_PORT` (default 3100) for joins and control links. Only the node holding the main lock accepts them.
  - A new node trades a `CLUSTER_JOIN_TOKEN` (valid for an hour, used once) for a node secret, kept in `NODE_SECRET_FILE`. Nodes without the `main` role hold a WebSocket control link to the main node with that secret and reconnect when it drops.
  - The main node handles shutdown and resume orders from the event bus. A shutdown checks the quorum floor (50% of 2, 66% of 3, 75% of 4, 80% of 5 or more nodes staying up) unless forced, then tells the node to drain. A drained node parks in `maintenance` or `retired`, answers every request with 503 and stays parked across restarts until it is resumed.
  - `social.colibri.beta.server.listNodes` lists active nodes that serve clients, with a `/health` probe URL. `describeServer` advertises the `nodes` feature on a clustered AppView.
  - `nodes` gains `secret_hash`.
- 070ae7a: Run AppView nodes by role and shut them down gracefully.
  
  - `ROLES` decides what a node runs. `api` serves XRPC, blobs and embeds. `live` accepts event sockets. `voice` starts the SFU and voice signaling. `main` runs ingest, sweeps, heals and migration jobs, but only on the one node holding the main Postgres advisory lock. Another `main` node waits and takes over when the holder goes away.
  - Migrations run only on `main` nodes, one at a time behind their own advisory lock.
  - `DATABASE_READ_URL` sends reads to a Postgres replica. Writes and transactions stay on `DATABASE_URL`.
  - On SIGTERM or SIGINT a node drains: `/health` answers 503 with the deadline, every event socket gets a `drainNotice`, and the node waits until its connections are gone or the deadline passes. The deadline is `DRAIN_GRACE_MINUTES` (default 120) when other active nodes can take the clients, and 15 seconds when the node is alone. A second signal skips the wait.
  - A node that loses the main lock shuts down with exit code 1, so its supervisor restarts it.
  - `@colibri-social/appview-db` exports `holdLock`, `postgresAdvisoryLock` and `grantedLock`, and `Database.advisoryLock()`.
  - The single-node `docker-compose.yml` gives the container 45 seconds to stop.
- 43899d5: Run voice calls across AppView nodes.
  
  - Each SFU worker listens on one UDP and TCP port through a mediasoup `WebRtcServer`, starting at `SFU_RTC_PORT` (default 40000). `SFU_RTC_MIN_PORT` and `SFU_RTC_MAX_PORT` are removed. The compose file publishes 40000-40031.
  - The SFU reads its settings from the AppView config. `SFU_INITIAL_OUTGOING_BITRATE` is part of it now, and `voiceSfuConfigFromEnv` is removed from `@colibri-social/voice`.
  - A call runs on one node. `voice_calls` pins it there, and a join on another node answers with `callElsewhere`. A call on a node that stopped reporting moves to the next node someone joins on.
  - Who is in a call lives in the new `voice_participants` table, so presence shows voice state from every node and `voice.moderate` reaches a call on any node over the event bus. The main node clears participants of nodes that stopped reporting and announces that they left.
  - Server mutes and deafens are stored per Space member in the new `voice_moderation` table. They apply in every voice channel of the Space and last across calls, restarts and nodes until a moderator lifts them.
  - A call that grows past `SFU_PARTICIPANTS_PER_WORKER` (default 20) participants per worker takes another worker, up to `SFU_WORKER_COUNT`. Its routers pipe every producer to each other, so everyone still hears everyone. New calls start on the worker with the fewest routers.
  - With `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` set, every transport gets Cloudflare TURN credentials valid for 24 hours, next to `SFU_ICE_SERVERS`.
  - When a voice node drains, every call gets a `migrationProposal` with the other voice nodes. Participants answer with `rttReport`, and after `VOICE_MIGRATION_NOTICE_SECONDS` (default 60) or a `moveNow` the call moves with `migrateTo` to the node with the lowest worst-case round trip. A node that shuts down tells remaining callers `nodeClosed`. `joined` carries the node ID and region.
  - `Database` exposes `primary` for reads that can't wait for a replica.

## 0.22.0

### Minor Changes

- aea9292: Add the foundation for running the AppView as a network of nodes.
  
  Lexicons:
  - `social.colibri.beta.server.listNodes` lists the nodes that accept clients, each with a region, roles, an endpoint and a probe URL.
  - `describeServer` can report the `nodes` feature.
  - The sync socket gains a `drainNotice` frame, a `writeState` frame and a `ReadOnly` error.
  - Voice signaling gains `migrationProposal`, `rttReport`, `migrateTo`, `moveNow` and `callElsewhere`. `joined` carries the node ID and region, and `disconnected` adds the `nodeClosed` and `migrated` reasons.
  - `attachmentView` has an optional `previewUrl` for a smaller inline image.
  - `listMessages` can name `unavailableAuthors` when a page is missing messages from an unreachable PDS.
  
  Database:
  - New tables for the node registry, join tokens, cluster config and state, voice call placement, oversized event payloads and telemetry state.
  - New columns: `presence_connections.node_id`, `space_repos.host` and `messages.rehydrated_at`.
  - `Database.ping()` checks the connection on SQLite and Postgres.
  - `openTestDatabase` creates a throwaway Postgres database when `TEST_DATABASE_URL` is set.
  
  AppView:
  - `/health` works on Postgres.
  - New settings: `ROLES`, `NODE_ID`, `NODE_REGION`, `MAIN_NODE_URL`, `DATABASE_READ_URL`, `DRAIN_GRACE_MINUTES`, `WRITE_QUEUE_SECONDS`, `MESSAGE_RETENTION_DAYS`, `SFU_RTC_PORT`, `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`, `BLOB_DISK_CACHE_DIR`, `BLOB_DISK_CACHE_MAX_BYTES`, `COLIBRI_TELEMETRY_DISABLED` and `DO_NOT_TRACK`. Nothing reads them yet.

## 0.21.0

### Minor Changes

- d52006b: Add private user blocks. The `social.colibri.beta.actor.block` record lives in the personal preferences space, one record per blocked DID, and `social.colibri.beta.actor.putBlocks` pushes the whole list to the AppView. `defs#preferences` gains `blocks`, so `getPreferences` and the live preferences event carry it. A blocked author's messages produce no notification or push for the blocker, a ping from them no longer brings the blocker back into a thread they left, and their existing notifications leave the blocker's inbox, unread count and badge. The new `blocks` table is added by migration 0033 and is purged on account deletion.
- e3aa164: Hold back push notifications while the recipient is active on another device. Clients send the new `activity` sync frame while they are visible and focused, and each one keeps the account active for 5 minutes. Notification rows still land, so unread and mention badges keep counting. A message in a channel that any of the account's devices has open skips both the row and the push.
  
  Track the channel in view and the activity per connection in the new `presence_connections` table, so one device no longer overwrites another's view. Connections refresh their row every 30 seconds, and rows older than 2 minutes are ignored and swept at startup, which clears views left behind by a restart. The `viewing_channel` column on `user_presence` is dropped.
  
  Voice channel messages and edits no longer push to anyone, since the only people they reached were the call's participants. The notification rows stay.

## 0.20.1

### Patch Changes

- f583cda: Store a volume for in-app sound effects with the other client preferences, so the setting follows you across devices

## 0.20.0

### Minor Changes

- ea8de44: Add the `hide_owner_badge` column to `communities`.
- ea8de44: Add the `emoji` and `customEmoji` kinds to the `RoleBadge` type stored in the roles `badge` column.

## 0.19.0

### Minor Changes

- 7097dbf: Let `social.colibri.beta.actor.putMutes` carry an optional `leftThreads` list next to `mutes`, which is now optional too. Each list a request carries replaces the stored copy, and a list it leaves out stays as it is. `getPreferences` returns the list as `leftThreads`. A user who left a thread gets no plain message notifications for it and drops out of its member list unless they follow it. A mention or a reply in the thread brings them back and removes the entry. The new `left_threads` table holds the list.
- 73d1143: Let owners host a community on an account of their own through OAuth, and move a community account off this AppView's PDS. `social.colibri.beta.community.authorizeHost` starts a sign-in as the community account, which adopts it as a new community or reconnects an existing one, and `getHostAuthorization` reports the outcome. `getHosting` tells administrators where the account lives and whether the AppView needs a new sign-in. `handOverHost` sets the owner's email on an account this AppView hosts and returns a new password that works for 60 minutes, after which the AppView replaces it unless the account moved. A community whose account moved to another server asks for a sign-in again, and its password is no longer reset on this AppView's PDS. Host sign-in needs `HOST_OAUTH_PRIVATE_KEY`, and `HOST_OAUTH_RETURN_URL` sets where the browser lands afterwards. The permission set for managing communities includes the four new methods.

### Patch Changes

- 3116a04: Read a custom emoji the index hasn't seen yet straight from its owner's PDS and refresh an owner's emoji catalog once it's an hour old. Send the full message, attachments and reply included, with each notification. Answer `listMessages` without waiting for link previews, profiles, or handle checks, and send late link previews as message updates. Keep link previews in the new `link_previews` table so they survive restarts.

## 0.18.1

### Patch Changes

- aea592c: Keep the list of legacy communities a user removed from their sidebar when storing and serving client preferences

## 0.18.0

### Minor Changes

- 817469f: Run legacy community migrations as resumable background jobs that copy bans, serve legacy message history read-only in the migrated channels, mark that history as read for every member and retire the legacy community record when done. A community whose account this AppView can't sign in to moves into a newly provisioned account built from its public records, and its legacy record stays as it is

## 0.17.0

### Minor Changes

- cb51fa0: Moderators and owners can keep messages a moderator hid out of view, everywhere or in single Spaces. `actor.clientPreferences` and `actor.defs#clientPreferences` gain an optional `hideModeratedMessages` flag. The new `actor.spaceModeration` record, keyed by the community DID, overrides it for one community, and `actor.putSpaceModeration` pushes it with `hideModeratedMessages` or `remove`. `actor.defs#preferences` lists the overrides in `spaceModerations`, and the account permission set covers the new record and procedure. The AppView stores the overrides in the new `space_moderations` table.

## 0.16.0

### Minor Changes

- daa5699: A status can be emoji-only or use a custom emoji. `actor.defs#status` makes `text` optional and gains an optional `customEmoji` ref to a custom emoji record. `actor.setStatus` accepts `customEmoji` and `removeCustomEmoji`. The AppView keeps a status that has only an emoji, stores the custom emoji ref in the new `user_presence.status_custom_emoji` column, and rejects a uri that doesn't name an emoji record.

## 0.15.1

### Patch Changes

- 8eba18b: Store messages and reactions sent in voice channel chats, only push voice chat notifications and edits to people in the call, and add the `inboxPresentation` client preference

## 0.15.0

### Minor Changes

- 54abd78: Reactions can name the emoji record behind a custom shortcode. `social.colibri.beta.reaction` accepts an optional `customEmoji` reference, and `reactionView` and the live `reactionEvent` carry it. A reaction view reports the reference from the earliest reaction that named one.
- 54abd78: Threads can be closed and locked. `social.colibri.beta.thread.update` accepts `closed` and `locked`, and thread views carry `closedAt`, `locked` and the new `canEdit`, `canClose`, `canDelete` and `canLock` viewer flags. The member who opened a thread can rename, close, reopen and delete it while they can still read it. Members with `thread.manage` can do all of that on any thread and can lock it, which leaves writing to them alone. A new message in a closed thread reopens it.

## 0.14.0

### Minor Changes

- 384edf8: Every community has a Members role that everyone holds from the moment they join, so members can start threads. It can be edited but not deleted or taken away from anyone, it can't be mentioned, and communities and members missing it get it back automatically

## 0.13.0

### Minor Changes

- d2236e7: Users can follow a custom emoji pack or a single custom emoji. A follow is a private `social.colibri.beta.emoji.follow` record in the user's preferences space that points at the owner's pack or emoji, so renames, new images and pack membership changes reach followers.
  
  - `emoji.putFollow` pushes a follow record to the AppView, and a call without `subject` removes it.
  - `emoji.getLibrary` returns the user's own emoji plus everything they follow, each with an `available`, `missing` or `unreachable` state.
  - `emojiLibraryEvent` carries the whole library to a user's connections when their own emoji change, their follows change, or the owner of something they follow changes their emoji. It replaces `emojiEvent` for a user's own emoji, and `emojiEvent` now only covers community emoji.
  - `emojiView` no longer has `copyOf`.
  - The account permission set covers the follow record, `emoji.putFollow` and `emoji.getLibrary`, so existing sessions ask for consent again on their next sign-in.

## 0.12.0

### Minor Changes

- 56da297: Communities can have custom emoji and emoji packs. They're stored as Bluemoji records in the community's own repo, any repo's emoji can be listed with `emoji.getCatalog`, and changes reach clients live through `emojiEvent`.

## 0.11.0

### Minor Changes

- 25670ca: Clearing the inbox now clears it on every device, the channel list shows each channel's latest message in one request, jumping to an older message opens right at it, notifications name their thread, and the invites list updates live.

## 0.10.0

### Minor Changes

- ac08881: Adds per-user state that follows a user across devices:
  
  - `social.colibri.beta.actor.clientPreferences` holds client settings such as gesture controls, theme, link options, the Bluesky client, developer mode, voice view options and experiments.
  - `social.colibri.beta.actor.composerState` holds emoji usage, skin tone and recent GIFs.
  - `social.colibri.beta.actor.spaceNotification` sets a notification level for one community, keyed by its DID. `social.colibri.beta.actor.putSpaceNotification` pushes it to the AppView.
  - `notificationLevel` accepts `nothing`, which drops every notification, mentions included.
  - `social.colibri.beta.actor.mute` accepts `#mutedThread` subjects.
  
  `putSettings` takes `clientPreferences` and `composerState`, and `getPreferences`, `putSettings` and `preferencesEvent` return them together with `spaceNotifications`. Notification fan-out uses a community's level over the global one. The account permission set covers the new collections and procedure.

## 0.9.0

### Minor Changes

- d698add: Adds ownership transfer, category permissions and a custom emoji facet. The new `community.transferOwnership` procedure gives a member every protected owner role the caller holds and then removes those roles from the caller, who keeps their other roles. The category record, `category.create`, `category.update` and the category view gain `ownerOnly`, `allowedRoles`, `allowedMembers`, `visibleToRoles` and `visibleToMembers`, and the view adds `private`. A channel in a category inherits the category's read audience unless it sets its own `visibleToRoles` or `visibleToMembers`, and inherits its posting rules unless it sets its own `ownerOnly`, `allowedRoles` or `allowedMembers`. Space credentials, channel lists and live events all follow the inherited rules. The rich text facet gains `#customEmoji`, which points at an emoji record by `uri` and `cid` over the emoji's fallback text, and bridged messages keep that fallback text. The community settings record, `community.update` and the community view gain `customEmoji`, which is `all`, `local` or `none`. Message views drop custom emoji facets the community's policy disallows and keep the fallback text under them.

## 0.8.0

### Minor Changes

- 8e3c854: Adds direct APNs push for iOS and macOS, configured with `APNS_KEY`, `APNS_KEY_ID` and `APNS_TEAM_ID`, and includes the sender's name and avatar in every push.
- 6b3d5ef: Adds role badges and a Space-wide name colour override. A role carries an optional `badge`, either an icon from the client's curated set with an optional colour or an uploaded image of up to 256 KB. `role.create` and `role.update` take an icon badge, `role.update` clears one with `removeBadge`, and the new `role.putBadgeImage` uploads an image badge as the community. Role views return the badge with image badges served through a signed members-space link. The community settings record, `community.create`, `community.update` and the community view gain `overrideUserNameColors`, which hides members' own name colours in chat so only role colours show, and a member without a coloured role gets the default name colour.
- 6b3d5ef: Raises the status text limit from 32 to 64 bytes and adds `expiresAt` and `showWhileOffline` to the status. `actor.setStatus` takes both fields and clears an expiry with `removeExpiresAt`. Presence views and events leave out a status once its expiry has passed. `showWhileOffline` defaults to false and is passed through for clients to apply.

### Patch Changes

- ef70f83: Targets the 2026-10-01 atproto Spaces alpha. Space credentials are bound with HTTP Message Signatures and carry the audience of each request, a revoked or rejected credential is replaced once through a fresh delegation, sync follows `spaceRev` and catches up from `listRepos` after a gap, and `createSpace` sends `spaceType`. The vendored space lexicons move to atproto `679724ad`.

## 0.7.0

### Minor Changes

- 6e75d20: Adds bridges that relay channels, their threads, mentions, forwards and optionally moderation between a community and another chat service, starting with Discord, and can import a channel's earlier history, and indexes a message or reaction only when its author may post in that channel

## 0.6.0

### Minor Changes

- 1ed3c64: Presence now carries one activity per service an actor shares from, including what they are playing on atmosphere.games

## 0.5.0

### Minor Changes

- 4a7247d: A message can now carry a forwarded copy of another message, and the AppView serves it with its source channel or thread resolved

## 0.4.0

### Minor Changes

- 58aea35: Serve threads: a thread space projects to its own table, access follows the parent channel and the thread's own visibility, and the thread methods create, rename, repoint, delete and move messages between spaces. Notifications now check that the recipient may read the space, which stops a mention in a private channel or thread reaching someone outside it.

## 0.3.0

### Minor Changes

- 64d9500: Improve actor hydration, cache handle/identity resolution, fix listMembers `cursor` and `role` parameters usage, `getUnseen` index building improvements, add `space` to `notifications_unseen_idx`
- d7c4b6f: Stop invitations from bypassing join approval

## 0.2.1

### Patch Changes

- eebf5ef: Show what someone is listening to when they turn on shareActivity, read from the teal.fm records on their own account

## 0.2.0

### Minor Changes

- 396e6ef: Store a favourited GIF as the whole `embed.defs#gifView`, because an identifier cannot be turned back into one

## 0.1.0

### Minor Changes

- 229dde3: Make cross-AppView communities discoverable, and let a community bring its own DID
