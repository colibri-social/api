# @colibri-social/projections

## 1.19.21

### Patch Changes

- 71830b3: Fixes an error when the same reaction is stored twice at the same moment
- Updated dependencies [71830b3]
- Updated dependencies [8b71faf]
- Updated dependencies [87899ad]
  - @colibri-social/appview-db@0.29.14
  - @colibri-social/space@0.13.9

## 1.19.20

### Patch Changes

- Updated dependencies [a59f424]
  - @colibri-social/lexicons@2.53.2

## 1.19.19

### Patch Changes

- c1fa335: Reads the database less often when storing a message or reaction
- Updated dependencies [48024db]
  - @colibri-social/space@0.13.8

## 1.19.18

### Patch Changes

- 0e1083f: Fix channels and threads staying unread after you mark them as read without opening them, or from a notification. Return the unread status of every channel in Spaces with more than 50 channels
- Updated dependencies [f8fda3c]
- Updated dependencies [4af5fc5]
  - @colibri-social/lexicons@2.53.1
  - @colibri-social/appview-db@0.29.13

## 1.19.17

### Patch Changes

- 35c1d7c: Remember confirmed community host records across restarts
- 13bc979: Stop saving the position of each new message twice
- 1b35d57: Update dependencies to their latest minor and patch versions
- Updated dependencies [35c1d7c]
- Updated dependencies [5802fd3]
- Updated dependencies [425f7d8]
- Updated dependencies [1c6e030]
- Updated dependencies [3476cd8]
- Updated dependencies [a2bc6e2]
- Updated dependencies [1b35d57]
  - @colibri-social/appview-db@0.29.12
  - @colibri-social/space@0.13.7
  - @colibri-social/lexicons@2.53.0

## 1.19.16

### Patch Changes

- 5dfdb66: Batch notification label and move lookups per Space, cache legacy repo reads for 5 minutes, one query for migration jobs
- ca87cf6: Checked unread state in one query for a whole page, count moved messages in one query, limit to 8 parallel workers.
- 2c0f768: Cache moved message lookups per Space, cleared on every node when a label lands, label changes no longer revalidate ws and voice connections
- 7273ac8: Batch DB queries for channel previews, unread markers, moved messages. Use pre-checl result in unread check

## 1.19.15

### Patch Changes

- a311513: Keeps Space permissions, channels and categories in memory and refreshes them as soon as they change
- Updated dependencies [1595430]
  - @colibri-social/appview-db@0.29.11

## 1.19.14

### Patch Changes

- Updated dependencies [ebbe365]
- Updated dependencies [ebbe365]
- Updated dependencies [d99a6c3]
  - @colibri-social/appview-db@0.29.10

## 1.19.13

### Patch Changes

- a67087c: Adds `emojiPackOrder` to the `social.colibri.beta.actor.settings` record, `putSettings` and the preferences view. It holds the user's own and followed emoji packs in their preferred order, as pack URIs. It defaults to an empty list.
- 8b7ff3e: Read positions are stored per Space. Two Spaces with channels or threads that share a key, such as a legacy community migrated twice, no longer share one read position, and deleting one of them no longer clears the other's.
- Updated dependencies [a67087c]
- Updated dependencies [8b7ff3e]
- Updated dependencies [d9d9092]
  - @colibri-social/lexicons@2.52.1
  - @colibri-social/appview-db@0.29.9

## 1.19.12

### Patch Changes

- 8e0db2a: A notification for a message that a moderator moved now names the channel or thread the message moved to. Opening it goes to the message in its new place.
- 350e223: Messages read in the order their Space's host received them. A reply always sits below the message it answers, even when the sender's clock runs behind. Moved messages show up at the bottom of the channel they were moved to and return to their old position when moved back. Replies to a moved message show the message they answer. The Space's host records each message's position in the Space, so another AppView rebuilds the same order. Message views carry the position as `placement`, and read cursors and unread counts follow it.
- 350e223: Client preferences can hold a time format (auto, 12-hour or 24-hour) and a date format (auto, ISO 8601, day first or month first). The AppView stores both and returns them with the rest of the user's preferences.
- Updated dependencies [4ecb498]
- Updated dependencies [df3300a]
- Updated dependencies [350e223]
- Updated dependencies [b8aa336]
- Updated dependencies [463e463]
- Updated dependencies [350e223]
- Updated dependencies [13bb1f1]
  - @colibri-social/appview-db@0.29.8
  - @colibri-social/lexicons@2.52.0
  - @colibri-social/space@0.13.6

## 1.19.11

### Patch Changes

- 5fb04b5: Messages and reactions now have rate limits per channel, per Space and across the network, over 1 second, 10 seconds, 30 seconds, 1 minute and 1 hour. A record over a limit isn't shown to anyone. Sending through the AppView answers `RateLimitExceeded` with a `retry-after` header, and the author's own connections get a `rateLimited` frame for a record written straight to their PDS. Clients get the limit table in a `rateLimits` frame on connect and from `social.colibri.beta.server.getRateLimits`.
- 83867dc: A message or reaction refused because its author lacks the permission to post, react or attach stays refused.
- 6802b49: When someone moves your message into a thread, you follow that thread and get its notifications, unless you left it earlier.
- Updated dependencies [5fb04b5]
- Updated dependencies [83867dc]
- Updated dependencies [52cc241]
  - @colibri-social/appview-db@0.29.7
  - @colibri-social/lexicons@2.51.5

## 1.19.10

### Patch Changes

- Updated dependencies [0ba58a2]
  - @colibri-social/lexicons@2.51.4

## 1.19.9

### Patch Changes

- Updated dependencies [b33f63d]
  - @colibri-social/lexicons@2.51.3

## 1.19.8

### Patch Changes

- Updated dependencies [6027aee]
  - @colibri-social/appview-db@0.29.6

## 1.19.7

### Patch Changes

- 54ea518: Client preferences store a reduce motion choice (system, on or off). The GIF autoplay and loop limit settings cover every animated image, including custom emoji, avatars, banners and role badges.
- Updated dependencies [01376c9]
- Updated dependencies [8cc63ef]
- Updated dependencies [54ea518]
  - @colibri-social/lexicons@2.51.2
  - @colibri-social/appview-db@0.29.5

## 1.19.6

### Patch Changes

- Updated dependencies [ed7cf53]
  - @colibri-social/lexicons@2.51.1

## 1.19.5

### Patch Changes

- e152048: Spaces have a `handleChip` setting that picks which handle the Space header shows below its banner: the owner's handle (`owner`, the default), the Space host account's handle (`host`), or none (`none`). `community.update` sets it, and the community view returns it when it isn't `owner`
- 1ca6e26: Adds `doubleTapReactionCustomEmoji` to `social.colibri.beta.actor.defs#controls`, an AT URI for the custom emoji a double tap reacts with. The AppView stores it with the rest of a user's client preferences and returns it from `getPreferences`.
- 73813ee: Adds an Administrator role permission. Members with it can do everything the Owner role can except delete the Space, transfer ownership or change its hosting, and channel permissions never hide a channel from them or stop them posting. They still can't change roles at or above their own.
  
  Adds an "Attach files" permission, granted to every Space's default role. A channel can turn it off for a role or member, and the AppView then drops messages carrying files, including forwarded ones, from anyone who lacks it there.
  
  Editing a role now also needs the role to sit below your own highest role, so moving a role from above you to below you is refused.
- 0008f3a: Client preferences can store whether joining a Space with more than 75 members sets its notifications to mentions and replies. The setting syncs across devices like the other client preferences.
- dc4504c: Removes unused dependencies and dead code
- 36d5dd7: Client preferences can carry an `errorReports` setting, so turning off crash and error reports on one device applies to every device signed in to the same account.
- ca427b5: History imports that wait for another import in the same Space now show as queued, and finished imports no longer wait in line. Progress of imports that admins replaced or unlinked is cleared, so it no longer counts as stalled. Bridges import up to 5 messages per second per Space with bursts of 250, configurable with `BRIDGE_IMPORT_RATE` and `BRIDGE_IMPORT_BURST`.
- Updated dependencies [e152048]
- Updated dependencies [1ca6e26]
- Updated dependencies [d9566e6]
- Updated dependencies [73813ee]
- Updated dependencies [0008f3a]
- Updated dependencies [dc4504c]
- Updated dependencies [36d5dd7]
- Updated dependencies [85dcb40]
- Updated dependencies [ca427b5]
- Updated dependencies [266bda6]
  - @colibri-social/lexicons@2.51.0
  - @colibri-social/appview-db@0.29.4
  - @colibri-social/space@0.13.5

## 1.19.4

### Patch Changes

- eae0f34: New accounts get notifications for mentions and replies only. People who already have a notification setting keep it.
- Updated dependencies [eae0f34]
  - @colibri-social/appview-db@0.29.3

## 1.19.3

### Patch Changes

- Updated dependencies [9e0e919]
- Updated dependencies [7f4ae67]
- Updated dependencies [24912ae]
- Updated dependencies [4d12185]
  - @colibri-social/lexicons@2.50.1
  - @colibri-social/space@0.13.4

## 1.19.2

### Patch Changes

- Updated dependencies [0a78188]
  - @colibri-social/lexicons@2.50.0
  - @colibri-social/appview-db@0.29.2

## 1.19.1

### Patch Changes

- Updated dependencies [b1d071c]
- Updated dependencies [816acef]
- Updated dependencies [8a75c8c]
- Updated dependencies [489f892]
  - @colibri-social/appview-db@0.29.1
  - @colibri-social/lexicons@2.49.0
  - @colibri-social/space@0.13.3

## 1.19.0

### Minor Changes

- c379be5: Channels can move out of a category, and the channels outside any category keep the order they're arranged in.
- f0b4a91: Users can choose to show only one listening activity at a time. When they pick teal.fm, Rocksky or atradio, others see that app's activity while it's live and the newest other one when it isn't

### Patch Changes

- Updated dependencies [5537578]
- Updated dependencies [c379be5]
- Updated dependencies [1f14c06]
- Updated dependencies [f0b4a91]
- Updated dependencies [3ebf0f6]
  - @colibri-social/lexicons@2.48.0
  - @colibri-social/space@0.13.2
  - @colibri-social/appview-db@0.29.0

## 1.18.6

### Patch Changes

- Updated dependencies [96fab4c]
  - @colibri-social/appview-db@0.28.2

## 1.18.5

### Patch Changes

- Updated dependencies [6a4e033]
- Updated dependencies [b2a3f60]
  - @colibri-social/lexicons@2.47.1

## 1.18.4

### Patch Changes

- Updated dependencies [6b0ddca]
  - @colibri-social/lexicons@2.47.0

## 1.18.3

### Patch Changes

- Updated dependencies [f309abb]
  - @colibri-social/space@0.13.1

## 1.18.2

### Patch Changes

- Updated dependencies [db99a15]
  - @colibri-social/appview-db@0.28.1

## 1.18.1

### Patch Changes

- Updated dependencies [5e5d3b2]
  - @colibri-social/lexicons@2.46.1

## 1.18.0

### Minor Changes

- 01dc960: `actor.grantSpaceAccess` takes an optional `community`, which sends the grant to the AppView that manages that community. The new `remote_spaces` table holds the user's `actor.remoteSpace` records, and `actor.listCommunities` lists those communities next to local ones in the stored order. Communities whose AppView doesn't answer within 3 seconds come back in `unavailable`

### Patch Changes

- 56371fd: Add per-group sound volumes and keep polyfilled blobs readable while the main node drains:
  
  - `social.colibri.beta.actor.clientPreferences` and `actor.defs#clientPreferences` have a `soundVolumes` object (`actor.defs#soundVolumes`) with a volume in percent for the `ping`, `presence`, `mic` and `video` sound groups. The AppView stores and returns it with the other client preferences.
  - Every node reads and writes SeaweedFS directly at `POLYFILL_S3_CLUSTER_ENDPOINT` and falls back to reading through the main node when SeaweedFS can't be reached. The SeaweedFS bucket, region, keys and path style setting are shared cluster config, so a failover node holding the main role serves blobs, accepts uploads and sweeps unreferenced blobs.
- Updated dependencies [5137ec8]
- Updated dependencies [caa3ad8]
- Updated dependencies [1a258d1]
- Updated dependencies [8e55a30]
- Updated dependencies [5621e4c]
- Updated dependencies [858fcd1]
- Updated dependencies [01dc960]
- Updated dependencies [fb47131]
- Updated dependencies [56371fd]
- Updated dependencies [1c16c11]
- Updated dependencies [a48d881]
  - @colibri-social/lexicons@2.46.0
  - @colibri-social/appview-db@0.28.0
  - @colibri-social/space@0.13.0

## 1.17.6

### Patch Changes

- Updated dependencies [dae5858]
  - @colibri-social/appview-db@0.27.1

## 1.17.5

### Patch Changes

- Updated dependencies [5cb9f7b]
  - @colibri-social/appview-db@0.27.0

## 1.17.4

### Patch Changes

- dbd18da: Move to the `0.0.0-spaces-alpha-20261124235736` atproto packages, which address spaces as `at:space/{did}/{type}/{skey}`, drop the `legacySpaceUris` feature and `LEGACY_SPACE_URIS`, rewrite stored `at://{did}/space/...` URIs to the new form, and keep indexing records that still embed the old form
- Updated dependencies [dbd18da]
  - @colibri-social/appview-db@0.26.1
  - @colibri-social/lexicons@2.45.0
  - @colibri-social/space@0.12.1

## 1.17.3

### Patch Changes

- Updated dependencies [c8bfd4b]
  - @colibri-social/lexicons@2.44.0

## 1.17.2

### Patch Changes

- Updated dependencies [ff95f38]
  - @colibri-social/lexicons@2.43.0

## 1.17.1

### Patch Changes

- Updated dependencies [6cd05d3]
- Updated dependencies [1a985c7]
  - @colibri-social/lexicons@2.42.0

## 1.17.0

### Minor Changes

- 0d28440: Bridges that set up rooms with commands, such as Lightning, can connect to a community without a pairing code. `social.colibri.beta.bridge.install` takes a community and the bridge's handle or DID and writes a registration with platform `external`, the community DID as its remote space, and no linked or open channels. It answers `BridgeNotFound` when the handle or DID doesn't resolve and `AlreadyRegistered` when the bridge is already installed.
  
  Registrations gain an optional `channels` list of open channels, set through `bridge.update`. A bridge may read, subscribe to and post in an open channel and in its unrestricted threads without a room on the other service. `links` keep working as before.
  
  `social.colibri.beta.bridge.listChannels` lists a community's text channels that every member can read to the bridge holding the registration, with `viewer.canRead` and `viewer.canPost` set for the channels open to it. `permissionBridge` includes it, and `permissionCommunity` includes `bridge.install`. In `@colibri-social/bridge-core`, `ColibriClient.listChannels` calls it and `BridgeContext` gains `channels(community, registration)`.
  
  A bridge-core connector that implements `receiveChannelMessage` hears every new message in the open channels of its enabled registrations, as `OpenChannelMessage` with the author and the text as markdown. It skips edits, imported history and the bridge's own posts. `BridgeContext.reply()` posts in an open channel under a remote author's name, optionally as a reply to a message, and returns the new record key.

### Patch Changes

- Updated dependencies [0d28440]
  - @colibri-social/lexicons@2.41.0
  - @colibri-social/appview-db@0.26.0

## 1.16.4

### Patch Changes

- 6cf84e8: Add the `message.react` channel permission. It controls adding and removing reactions apart from `message.send`, so members can react in channels where they can't post. Every member holds it by default, existing Spaces get it on their default role, and channel and category overrides can allow or deny it. Reacting in a voice channel's chat also needs `voice.chat`. A channel's legacy posting allow list applies to reactions too. Projection admission checks each collection in a change on its own.
  
  Unfurl Klipy GIF page links through the Klipy items API. `embed.defs#gifView` gains optional `videoUrl` and `mimeType` fields for GIFs served as video, and saved GIF favorites keep both fields.
- Updated dependencies [6cf84e8]
  - @colibri-social/lexicons@2.40.0
  - @colibri-social/appview-db@0.25.2

## 1.16.3

### Patch Changes

- Updated dependencies [38bbf47]
  - @colibri-social/lexicons@2.39.2

## 1.16.2

### Patch Changes

- Updated dependencies [bb5fbb6]
  - @colibri-social/lexicons@2.39.1

## 1.16.1

### Patch Changes

- Updated dependencies [c35ee92]
  - @colibri-social/appview-db@0.25.1

## 1.16.0

### Minor Changes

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
- 6c5818a: Adds `recordExplorer` to `social.colibri.beta.actor.clientPreferences` and `social.colibri.beta.actor.defs#clientPreferences`. It names the site developer mode links open in, `pdsls` or `atprotoAt`, and the AppView stores and returns it with the other client preferences.

### Patch Changes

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
- Updated dependencies [919ce39]
- Updated dependencies [e7543ed]
- Updated dependencies [61e8260]
- Updated dependencies [61e8260]
- Updated dependencies [6c5818a]
  - @colibri-social/appview-db@0.25.0
  - @colibri-social/lexicons@2.39.0

## 1.15.4

### Patch Changes

- Updated dependencies [bc5e956]
- Updated dependencies [c9104d3]
- Updated dependencies [3b3b2b7]
- Updated dependencies [4bcbcf0]
- Updated dependencies [4bcbcf0]
  - @colibri-social/appview-db@0.24.0
  - @colibri-social/lexicons@2.38.0
  - @colibri-social/space@0.12.0

## 1.15.3

### Patch Changes

- Updated dependencies [7447c85]
  - @colibri-social/appview-db@0.23.1

## 1.15.2

### Patch Changes

- Updated dependencies [aadf535]
- Updated dependencies [75c544f]
- Updated dependencies [1205701]
- Updated dependencies [573ec8e]
- Updated dependencies [070ae7a]
- Updated dependencies [43899d5]
  - @colibri-social/appview-db@0.23.0

## 1.15.1

### Patch Changes

- Updated dependencies [aea9292]
- Updated dependencies [19be678]
  - @colibri-social/lexicons@2.37.0
  - @colibri-social/appview-db@0.22.0
  - @colibri-social/space@0.11.1

## 1.15.0

### Minor Changes

- d52006b: Add private user blocks. The `social.colibri.beta.actor.block` record lives in the personal preferences space, one record per blocked DID, and `social.colibri.beta.actor.putBlocks` pushes the whole list to the AppView. `defs#preferences` gains `blocks`, so `getPreferences` and the live preferences event carry it. A blocked author's messages produce no notification or push for the blocker, a ping from them no longer brings the blocker back into a thread they left, and their existing notifications leave the blocker's inbox, unread count and badge. The new `blocks` table is added by migration 0033 and is purged on account deletion.
- e3aa164: Address reactions and replies by full record URI. `social.colibri.beta.reaction` gains an optional `uri` and `social.colibri.beta.message` an optional `parentUri`, next to the existing `target` and `parent` references. The projections read the URI first and fall back to the reference when the URI is missing, unparseable, in another space, or in another collection. `bridge.addReaction` takes an optional `uri`, and `bridge.postMessage` and `bridge.importMessages` take an optional `parentUri`. Records the community writes for a bridge carry both forms.
  
  `reactionEvent` gains `uri` for the target message and `reaction` for the reaction record itself, and its `target` now follows the URI when the record has one. Deleting a reaction record now publishes a `reactionEvent` with `event: "delete"`. A `messageEvent` delete carries `subjectUri`. `RecordDelete` in `@colibri-social/space-sync` carries the removed record's `previous` value when the store held it. `@colibri-social/space` adds `sameSpaceRecordPointer`, `tryParseSpaceRecordUri` and `trySpaceRecordUri`.

### Patch Changes

- Updated dependencies [d52006b]
- Updated dependencies [9d42e5c]
- Updated dependencies [e3aa164]
- Updated dependencies [e3aa164]
  - @colibri-social/lexicons@2.36.0
  - @colibri-social/appview-db@0.21.0
  - @colibri-social/space@0.11.0

## 1.14.2

### Patch Changes

- Updated dependencies [7480051]
- Updated dependencies [a6eb9be]
- Updated dependencies [b3f77f4]
  - @colibri-social/lexicons@2.35.0
  - @colibri-social/space@0.10.0

## 1.14.1

### Patch Changes

- 4ab879d: Fix channel reordering after a channel was deleted, and repair every category's channel order on startup and on each reorder. A new channel now takes its category's visibility rules as soon as it syncs. Messages edited outside Colibri now show as edited, a second reaction record with the same emoji no longer leaves a stale reaction behind, and links that point straight at an image, SVG included, now preview as that image.
- f583cda: Store a volume for in-app sound effects with the other client preferences, so the setting follows you across devices
- Updated dependencies [f583cda]
  - @colibri-social/lexicons@2.34.0
  - @colibri-social/appview-db@0.20.1

## 1.14.0

### Minor Changes

- ea8de44: Project emoji role badges, both Unicode and custom emoji.

### Patch Changes

- ea8de44: Keep a thread's last activity at the server clock when its thread record is dated ahead, and project the new `hideOwnerBadge` Space setting.
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
  - @colibri-social/appview-db@0.20.0
  - @colibri-social/lexicons@2.33.0

## 1.13.6

### Patch Changes

- a3a2f09: Load only the reactions and labels a message page shows, and look up the community and the reader's permissions once per page.
- 7097dbf: Refuse a message whose record key isn't a TID, or whose record key or `createdAt` is more than 15 minutes ahead of the server clock. Refuse a newly created message whose record key is more than 24 hours older than the commit that created it, except for history a bridge imported. A thread's last activity never moves past the server clock. Add `pnpm --filter @colibri-social/appview purge-future-messages`, which lists projected messages dated more than 15 minutes ahead and the thread activity it would rewind, and deletes them with `--apply`.
- Updated dependencies [3116a04]
- Updated dependencies [7097dbf]
- Updated dependencies [7097dbf]
- Updated dependencies [73d1143]
  - @colibri-social/appview-db@0.19.0
  - @colibri-social/lexicons@2.32.0
  - @colibri-social/space@0.9.0

## 1.13.5

### Patch Changes

- Updated dependencies [dd7a07e]
  - @colibri-social/lexicons@2.31.0

## 1.13.4

### Patch Changes

- aea592c: Keep the list of legacy communities a user removed from their sidebar when storing and serving client preferences
- Updated dependencies [aea592c]
- Updated dependencies [0b325da]
  - @colibri-social/lexicons@2.30.0
  - @colibri-social/appview-db@0.18.1
  - @colibri-social/space@0.8.0

## 1.13.3

### Patch Changes

- dc2a71b: Serve attachment images whose stored blob reference is nested, and store blob references in one plain form
- Updated dependencies [817469f]
- Updated dependencies [817469f]
- Updated dependencies [dc2a71b]
- Updated dependencies [817469f]
- Updated dependencies [dc2a71b]
  - @colibri-social/appview-db@0.18.0
  - @colibri-social/lexicons@2.29.0

## 1.13.2

### Patch Changes

- Updated dependencies [5fd5282]
  - @colibri-social/lexicons@2.28.0

## 1.13.1

### Patch Changes

- Updated dependencies [572ef3b]
  - @colibri-social/lexicons@2.27.0

## 1.13.0

### Minor Changes

- cb51fa0: Moderators and owners can keep messages a moderator hid out of view, everywhere or in single Spaces. `actor.clientPreferences` and `actor.defs#clientPreferences` gain an optional `hideModeratedMessages` flag. The new `actor.spaceModeration` record, keyed by the community DID, overrides it for one community, and `actor.putSpaceModeration` pushes it with `hideModeratedMessages` or `remove`. `actor.defs#preferences` lists the overrides in `spaceModerations`, and the account permission set covers the new record and procedure. The AppView stores the overrides in the new `space_moderations` table.

### Patch Changes

- Updated dependencies [cb51fa0]
  - @colibri-social/lexicons@2.26.0
  - @colibri-social/appview-db@0.17.0

## 1.12.2

### Patch Changes

- Updated dependencies [daa5699]
  - @colibri-social/lexicons@2.25.0
  - @colibri-social/appview-db@0.16.0

## 1.12.1

### Patch Changes

- 8eba18b: Store messages and reactions sent in voice channel chats, only push voice chat notifications and edits to people in the call, and add the `inboxPresentation` client preference
- Updated dependencies [8eba18b]
- Updated dependencies [8eba18b]
  - @colibri-social/lexicons@2.24.0
  - @colibri-social/appview-db@0.15.1

## 1.12.0

### Minor Changes

- 54abd78: Reactions can name the emoji record behind a custom shortcode. `social.colibri.beta.reaction` accepts an optional `customEmoji` reference, and `reactionView` and the live `reactionEvent` carry it. A reaction view reports the reference from the earliest reaction that named one.
- 54abd78: Threads can be closed and locked. `social.colibri.beta.thread.update` accepts `closed` and `locked`, and thread views carry `closedAt`, `locked` and the new `canEdit`, `canClose`, `canDelete` and `canLock` viewer flags. The member who opened a thread can rename, close, reopen and delete it while they can still read it. Members with `thread.manage` can do all of that on any thread and can lock it, which leaves writing to them alone. A new message in a closed thread reopens it.

### Patch Changes

- Updated dependencies [54abd78]
- Updated dependencies [54abd78]
  - @colibri-social/lexicons@2.23.0
  - @colibri-social/appview-db@0.15.0

## 1.11.0

### Minor Changes

- 384edf8: Every community has a Members role that everyone holds from the moment they join, so members can start threads. It can be edited but not deleted or taken away from anyone, it can't be mentioned, and communities and members missing it get it back automatically

### Patch Changes

- Updated dependencies [384edf8]
- Updated dependencies [384edf8]
  - @colibri-social/lexicons@2.22.0
  - @colibri-social/appview-db@0.14.0
  - @colibri-social/space@0.7.0

## 1.10.1

### Patch Changes

- Updated dependencies [3e21750]
  - @colibri-social/lexicons@2.21.0

## 1.10.0

### Minor Changes

- d2236e7: Users can follow a custom emoji pack or a single custom emoji. A follow is a private `social.colibri.beta.emoji.follow` record in the user's preferences space that points at the owner's pack or emoji, so renames, new images and pack membership changes reach followers.
  
  - `emoji.putFollow` pushes a follow record to the AppView, and a call without `subject` removes it.
  - `emoji.getLibrary` returns the user's own emoji plus everything they follow, each with an `available`, `missing` or `unreachable` state.
  - `emojiLibraryEvent` carries the whole library to a user's connections when their own emoji change, their follows change, or the owner of something they follow changes their emoji. It replaces `emojiEvent` for a user's own emoji, and `emojiEvent` now only covers community emoji.
  - `emojiView` no longer has `copyOf`.
  - The account permission set covers the follow record, `emoji.putFollow` and `emoji.getLibrary`, so existing sessions ask for consent again on their next sign-in.

### Patch Changes

- Updated dependencies [d2236e7]
- Updated dependencies [d2236e7]
  - @colibri-social/lexicons@2.20.0
  - @colibri-social/appview-db@0.13.0

## 1.9.4

### Patch Changes

- Updated dependencies [56da297]
  - @colibri-social/lexicons@2.19.0
  - @colibri-social/appview-db@0.12.0
  - @colibri-social/space@0.6.0

## 1.9.3

### Patch Changes

- Updated dependencies [bf32399]
- Updated dependencies [25670ca]
- Updated dependencies [8e4e6c1]
- Updated dependencies [bf32399]
  - @colibri-social/lexicons@2.18.0
  - @colibri-social/appview-db@0.11.0

## 1.9.2

### Patch Changes

- Updated dependencies [9034d25]
- Updated dependencies [9034d25]
- Updated dependencies [58b7b76]
  - @colibri-social/lexicons@2.17.0

## 1.9.1

### Patch Changes

- Updated dependencies [3f9768e]
  - @colibri-social/lexicons@2.16.0

## 1.9.0

### Minor Changes

- ac08881: Adds per-user state that follows a user across devices:
  
  - `social.colibri.beta.actor.clientPreferences` holds client settings such as gesture controls, theme, link options, the Bluesky client, developer mode, voice view options and experiments.
  - `social.colibri.beta.actor.composerState` holds emoji usage, skin tone and recent GIFs.
  - `social.colibri.beta.actor.spaceNotification` sets a notification level for one community, keyed by its DID. `social.colibri.beta.actor.putSpaceNotification` pushes it to the AppView.
  - `notificationLevel` accepts `nothing`, which drops every notification, mentions included.
  - `social.colibri.beta.actor.mute` accepts `#mutedThread` subjects.
  
  `putSettings` takes `clientPreferences` and `composerState`, and `getPreferences`, `putSettings` and `preferencesEvent` return them together with `spaceNotifications`. Notification fan-out uses a community's level over the global one. The account permission set covers the new collections and procedure.

### Patch Changes

- Updated dependencies [ac08881]
- Updated dependencies [ac08881]
  - @colibri-social/lexicons@2.15.0
  - @colibri-social/appview-db@0.10.0

## 1.8.0

### Minor Changes

- d698add: Adds ownership transfer, category permissions and a custom emoji facet. The new `community.transferOwnership` procedure gives a member every protected owner role the caller holds and then removes those roles from the caller, who keeps their other roles. The category record, `category.create`, `category.update` and the category view gain `ownerOnly`, `allowedRoles`, `allowedMembers`, `visibleToRoles` and `visibleToMembers`, and the view adds `private`. A channel in a category inherits the category's read audience unless it sets its own `visibleToRoles` or `visibleToMembers`, and inherits its posting rules unless it sets its own `ownerOnly`, `allowedRoles` or `allowedMembers`. Space credentials, channel lists and live events all follow the inherited rules. The rich text facet gains `#customEmoji`, which points at an emoji record by `uri` and `cid` over the emoji's fallback text, and bridged messages keep that fallback text. The community settings record, `community.update` and the community view gain `customEmoji`, which is `all`, `local` or `none`. Message views drop custom emoji facets the community's policy disallows and keep the fallback text under them.
- d698add: Keeps read state in step across a user's sessions. The new `sync.defs#readCursorEvent` carries a community and the read cursors that moved, and `channel.putReadCursors` sends it to every session of the caller. A read record that arrives through sync sends it too. `putReadCursors` and the read record projection keep the newer cursor per channel or thread, and leave channels the write omits untouched, so a cursor from a stale device never moves read state backwards. The `@colibri-social/projections` package exports the merge as `mergeReadCursors`. Following or unfollowing a thread sends the follower's sessions a `threadEvent` update with their new viewer state. A `seenEvent` sent for `notification.updateSeenForMessage` names the message in a new optional `message` field, so other sessions can clear that notification.

### Patch Changes

- Updated dependencies [d698add]
- Updated dependencies [d698add]
- Updated dependencies [d698add]
  - @colibri-social/lexicons@2.14.0
  - @colibri-social/appview-db@0.9.0

## 1.7.0

### Minor Changes

- 6b3d5ef: Adds role badges and a Space-wide name colour override. A role carries an optional `badge`, either an icon from the client's curated set with an optional colour or an uploaded image of up to 256 KB. `role.create` and `role.update` take an icon badge, `role.update` clears one with `removeBadge`, and the new `role.putBadgeImage` uploads an image badge as the community. Role views return the badge with image badges served through a signed members-space link. The community settings record, `community.create`, `community.update` and the community view gain `overrideUserNameColors`, which hides members' own name colours in chat so only role colours show, and a member without a coloured role gets the default name colour.

### Patch Changes

- Updated dependencies [8e3c854]
- Updated dependencies [6b3d5ef]
- Updated dependencies [ef70f83]
- Updated dependencies [6b3d5ef]
  - @colibri-social/appview-db@0.8.0
  - @colibri-social/lexicons@2.13.0
  - @colibri-social/space@0.5.0

## 1.6.1

### Patch Changes

- Updated dependencies [326c689]
  - @colibri-social/lexicons@2.12.1

## 1.6.0

### Minor Changes

- 6e75d20: Adds bridges that relay channels, their threads, mentions, forwards and optionally moderation between a community and another chat service, starting with Discord, and can import a channel's earlier history, and indexes a message or reaction only when its author may post in that channel

### Patch Changes

- Updated dependencies [6e75d20]
- Updated dependencies [c80c110]
- Updated dependencies [d8e32d1]
  - @colibri-social/appview-db@0.7.0
  - @colibri-social/lexicons@2.12.0
  - @colibri-social/space@0.4.0

## 1.5.1

### Patch Changes

- Updated dependencies [1ed3c64]
  - @colibri-social/lexicons@2.11.0
  - @colibri-social/appview-db@0.6.0
  - @colibri-social/space@0.3.0

## 1.5.0

### Minor Changes

- 4a7247d: A message can now carry a forwarded copy of another message, and the AppView serves it with its source channel or thread resolved

### Patch Changes

- Updated dependencies [4a7247d]
- Updated dependencies [b6f4239]
  - @colibri-social/lexicons@2.10.0
  - @colibri-social/appview-db@0.5.0

## 1.4.0

### Minor Changes

- 58aea35: Serve threads: a thread space projects to its own table, access follows the parent channel and the thread's own visibility, and the thread methods create, rename, repoint, delete and move messages between spaces. Notifications now check that the recipient may read the space, which stops a mention in a private channel or thread reaching someone outside it.

### Patch Changes

- Updated dependencies [58aea35]
- Updated dependencies [58aea35]
  - @colibri-social/lexicons@2.9.1
  - @colibri-social/appview-db@0.4.0

## 1.3.5

### Patch Changes

- Updated dependencies [305fd99]
  - @colibri-social/lexicons@2.9.0

## 1.3.4

### Patch Changes

- Updated dependencies [64d9500]
- Updated dependencies [d7c4b6f]
  - @colibri-social/appview-db@0.3.0
  - @colibri-social/lexicons@2.8.0

## 1.3.3

### Patch Changes

- eebf5ef: Show what someone is listening to when they turn on shareActivity, read from the teal.fm records on their own account
- Updated dependencies [eebf5ef]
  - @colibri-social/lexicons@2.7.0
  - @colibri-social/appview-db@0.2.1

## 1.3.2

### Patch Changes

- Updated dependencies [bad9064]
  - @colibri-social/lexicons@2.6.0

## 1.3.1

### Patch Changes

- dc9ea5c: Reconcile a mute by its subject rather than its record key, so the immediate `actor.putMutes` push and the later repo sync of the same mute no longer collide on the one-mute-per-subject index and strand the user's preferences space with an unapplied cursor
- Updated dependencies [38dc331]
- Updated dependencies [07d1508]
  - @colibri-social/lexicons@2.5.0

## 1.3.0

### Minor Changes

- d2c8938: Gate voice joins on the same permission as posting, and disconnect a participant whose access changes mid-call

### Patch Changes

- 1c863c7: Keep a community picture, banner and message attachment after it is saved, by converting blob references between their json and lexicon forms at every boundary
- Updated dependencies [1c863c7]
- Updated dependencies [d175422]
- Updated dependencies [132dd5a]
- Updated dependencies [d2c8938]
  - @colibri-social/lexicons@2.4.0
  - @colibri-social/space@0.2.1

## 1.2.1

### Patch Changes

- 152a8fb: Keep a channel's `visibleToRoles` and `visibleToMembers` when projecting its record
- Updated dependencies [152a8fb]
- Updated dependencies [152a8fb]
  - @colibri-social/space@0.2.0
  - @colibri-social/lexicons@2.3.0

## 1.2.0

### Minor Changes

- efcadc8: Let a mute name a channel

### Patch Changes

- Updated dependencies [efcadc8]
- Updated dependencies [efcadc8]
- Updated dependencies [efcadc8]
- Updated dependencies [efcadc8]
  - @colibri-social/lexicons@2.2.0

## 1.1.0

### Minor Changes

- 396e6ef: Store a favourited GIF as the whole `embed.defs#gifView`, because an identifier cannot be turned back into one

### Patch Changes

- Updated dependencies [396e6ef]
- Updated dependencies [396e6ef]
  - @colibri-social/lexicons@2.1.0
  - @colibri-social/appview-db@0.2.0

## 1.0.1

### Patch Changes

- Updated dependencies [a39c928]
- Updated dependencies [229dde3]
  - @colibri-social/lexicons@2.0.0
  - @colibri-social/appview-db@0.1.0

## 1.0.0

### Major Changes

- 49310eb: Move every Colibri schema to the `social.colibri.beta.*` namespace

### Patch Changes

- bd2a38c: Enforce `hidden` labels server-side instead of forwarding them as advice
- Updated dependencies [49310eb]
- Updated dependencies [bd2a38c]
  - @colibri-social/lexicons@1.0.0
  - @colibri-social/space@0.1.1

## 0.0.1

### Patch Changes

- Updated dependencies [42ec07e]
  - @colibri-social/lexicons@0.1.0
  - @colibri-social/space@0.1.0
