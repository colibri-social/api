# @colibri-social/community

## 2.21.32

### Patch Changes

- Updated dependencies [71830b3]
- Updated dependencies [8b71faf]
- Updated dependencies [87899ad]
  - @colibri-social/appview-db@0.29.14
  - @colibri-social/projections@1.19.21
  - @colibri-social/space@0.13.9

## 2.21.31

### Patch Changes

- d5038c2: Bridges catch up after the AppView was unavailable. Events from the other service are saved and sent in order once it is back, and messages, edits, deletions, reactions and threads missed on Colibri are relayed after a reconnect, up to 24 hours back. Sending the same bridged message twice no longer creates a duplicate

## 2.21.30

### Patch Changes

- cd89b6e: Fixes threads on moved messages. You can start a thread on a moved message, every thread that sits with a message moves along with it, and a thread that was moved on its own stays where it is
- Updated dependencies [a59f424]
  - @colibri-social/lexicons@2.53.2
  - @colibri-social/projections@1.19.20

## 2.21.29

### Patch Changes

- c1fa335: Reads the database less often when storing a message or reaction
- a6825b8: Loads thread updates for all viewers of a community together, and keeps sending them when one viewer fails
- Updated dependencies [48024db]
- Updated dependencies [c1fa335]
  - @colibri-social/space@0.13.8
  - @colibri-social/projections@1.19.19

## 2.21.28

### Patch Changes

- Updated dependencies [f8fda3c]
- Updated dependencies [4af5fc5]
- Updated dependencies [0e1083f]
  - @colibri-social/lexicons@2.53.1
  - @colibri-social/appview-db@0.29.13
  - @colibri-social/projections@1.19.18

## 2.21.27

### Patch Changes

- 5802fd3: Import bridged messages under a nearby record key when the host refuses the original, and count relays that need a Space owner to sign in again apart from failures
- 77844ce: Keep the avatar on earlier bridged messages when someone changes it
- 1b35d57: Update dependencies to their latest minor and patch versions
- Updated dependencies [35c1d7c]
- Updated dependencies [5802fd3]
- Updated dependencies [425f7d8]
- Updated dependencies [1c6e030]
- Updated dependencies [13bc979]
- Updated dependencies [3476cd8]
- Updated dependencies [a2bc6e2]
- Updated dependencies [1b35d57]
  - @colibri-social/appview-db@0.29.12
  - @colibri-social/projections@1.19.17
  - @colibri-social/space@0.13.7
  - @colibri-social/lexicons@2.53.0

## 2.21.26

### Patch Changes

- a714814: Count loader cache hits and misses by cache and key kind
- 2c0f768: Cache moved message lookups per Space, cleared on every node when a label lands, label changes no longer revalidate ws and voice connections
- Updated dependencies [5dfdb66]
- Updated dependencies [ca87cf6]
- Updated dependencies [2c0f768]
- Updated dependencies [7273ac8]
  - @colibri-social/projections@1.19.16

## 2.21.25

### Patch Changes

- a311513: Keeps Space permissions, channels and categories in memory and refreshes them as soon as they change
- Updated dependencies [a311513]
- Updated dependencies [1595430]
  - @colibri-social/projections@1.19.15
  - @colibri-social/appview-db@0.29.11

## 2.21.24

### Patch Changes

- 2d2affc: Opening a Space or a channel checks your permissions faster, and unread badges stay quick in channels with many hidden or moved messages.
- Updated dependencies [ebbe365]
- Updated dependencies [ebbe365]
- Updated dependencies [d99a6c3]
  - @colibri-social/appview-db@0.29.10
  - @colibri-social/projections@1.19.14

## 2.21.23

### Patch Changes

- 8b7ff3e: Read positions are stored per Space. Two Spaces with channels or threads that share a key, such as a legacy community migrated twice, no longer share one read position, and deleting one of them no longer clears the other's.
- d9d9092: Improves bridge import tier handling so small Discord servers still get longer history imports. In `@colibri-social/bridge-core`, `historyHorizon` replaces the connector's `countHistory`, and `HistoryCapOptions` takes `tiers` and `memberDays` instead of `days`.
- Updated dependencies [a67087c]
- Updated dependencies [8b7ff3e]
- Updated dependencies [d9d9092]
  - @colibri-social/lexicons@2.52.1
  - @colibri-social/appview-db@0.29.9
  - @colibri-social/projections@1.19.13

## 2.21.22

### Patch Changes

- b106e1b: Administrators follow the same role hierarchy as everyone else. They can only edit, delete, grant or revoke roles below their own highest role, and only kick, ban or moderate members below them. An administrator can no longer remove their own Administrator permission.
- a4ab307: Creating a private channel or category always keeps it visible to you. When the audience you pick leaves you out, your account is added to it. Changing a channel's or category's overrides, or moving a channel into another category, fails with `SelfLockout` when it would hide the channel from you.
  
  Permission overrides now combine the way Discord's do. Within a channel or category, the default role's override applies first, then the other roles' overrides together, where any role's Allow beats any role's Deny, then your member override. A higher role's Deny no longer hides a lower role's Allow.
- 350e223: Messages read in the order their Space's host received them. A reply always sits below the message it answers, even when the sender's clock runs behind. Moved messages show up at the bottom of the channel they were moved to and return to their old position when moved back. Replies to a moved message show the message they answer. The Space's host records each message's position in the Space, so another AppView rebuilds the same order. Message views carry the position as `placement`, and read cursors and unread counts follow it.
- Updated dependencies [4ecb498]
- Updated dependencies [df3300a]
- Updated dependencies [8e0db2a]
- Updated dependencies [350e223]
- Updated dependencies [b8aa336]
- Updated dependencies [463e463]
- Updated dependencies [350e223]
- Updated dependencies [13bb1f1]
  - @colibri-social/appview-db@0.29.8
  - @colibri-social/lexicons@2.52.0
  - @colibri-social/projections@1.19.12
  - @colibri-social/space@0.13.6

## 2.21.21

### Patch Changes

- 83867dc: A message or reaction refused because its author lacks the permission to post, react or attach stays refused.
- 52cc241: Adds an optional `hideMessages` input to `community.ban` that hides the banned member's messages from the last hour, day, week, or all time
- Updated dependencies [5fb04b5]
- Updated dependencies [83867dc]
- Updated dependencies [52cc241]
- Updated dependencies [6802b49]
  - @colibri-social/appview-db@0.29.7
  - @colibri-social/lexicons@2.51.5
  - @colibri-social/projections@1.19.11

## 2.21.20

### Patch Changes

- Updated dependencies [0ba58a2]
  - @colibri-social/lexicons@2.51.4
  - @colibri-social/projections@1.19.10

## 2.21.19

### Patch Changes

- Updated dependencies [b33f63d]
  - @colibri-social/lexicons@2.51.3
  - @colibri-social/projections@1.19.9

## 2.21.18

### Patch Changes

- 6027aee: Members with the Administrator permission can act on every role and member below the Owner role, including roles at their own level and other administrators. Members without it still need a higher role than the one they change.
- 6027aee: Editing a message no longer pings anyone it already notified. Each recipient gets at most one ping per message, including edits written straight to the PDS without `updatedAt`, mentions of someone who was watching the channel when the message arrived, and edits made after the original notification was pruned.
- 5c3e303: Bridges handle a few failures without raising alerts:
  
  - Deleting a message on the other service no longer fails when the Colibri copy is already gone, or when the message came in through another bridge.
  - Avatar changes for one author are sent once, with the newest picture. The bridge uploads the picture again if the Space's host lost it, and retries when the AppView answers with a server error. AppView nodes give the main node more time to finish an avatar change.
  - A history import that loses access to a room halfway reports which permission is missing, and the import alert ignores missing permissions.
  - The stalled import count leaves out imports an admin requested again or whose link was removed.
- Updated dependencies [6027aee]
  - @colibri-social/appview-db@0.29.6
  - @colibri-social/projections@1.19.8

## 2.21.17

### Patch Changes

- 01376c9: Bridges report which rooms they lack permissions in, and why a history import failed when the bridge can't see a room or read its earlier messages. The Discord bridge checks the View Channel and Read Message History permissions before importing, refreshes its room list when a role changes, and resumes the import once the permissions are fixed.
- Updated dependencies [01376c9]
- Updated dependencies [8cc63ef]
- Updated dependencies [54ea518]
  - @colibri-social/lexicons@2.51.2
  - @colibri-social/appview-db@0.29.5
  - @colibri-social/projections@1.19.7

## 2.21.16

### Patch Changes

- 8a0dadf: Trying again after a Space setup on your own account failed partway no longer fails because some of the Space was already created.

## 2.21.15

### Patch Changes

- 26ae16d: `social.colibri.beta.channel.create` now indexes the new channel before it responds, so opening the channel right away no longer fails with `ChannelNotFound` while space sync catches up.

## 2.21.14

### Patch Changes

- ed7cf53: Bridged messages get their avatars back after the Space's host deleted the avatar file, stop replacing avatars for a registration once it's removed, park a member's host when it rejects the space credential with a bare `authentication required`.
- 0e4427a: `social.colibri.beta.bridge.replaceAvatar` now only reads the messages of the remote user whose avatar changed, and writes up to 50 of them per channel in one `applyWrites` call. Messages from the same Space no longer wait behind the rewrite.
- Updated dependencies [ed7cf53]
  - @colibri-social/lexicons@2.51.1
  - @colibri-social/projections@1.19.6

## 2.21.13

### Patch Changes

- 89a8ba9: Turning off "View channels" on a Space's default role now hides every channel from members who have no other way in. Spaces created or adopted since the last AppView restart gave every member read and post access regardless of the default role, and a restart re-granted the default permissions an admin had removed.
- 2a3d212: Saving a new Space picture and banner at the same time keeps both images
- e152048: Spaces have a `handleChip` setting that picks which handle the Space header shows below its banner: the owner's handle (`owner`, the default), the Space host account's handle (`host`), or none (`none`). `community.update` sets it, and the community view returns it when it isn't `owner`
- 73813ee: Adds an Administrator role permission. Members with it can do everything the Owner role can except delete the Space, transfer ownership or change its hosting, and channel permissions never hide a channel from them or stop them posting. They still can't change roles at or above their own.
  
  Adds an "Attach files" permission, granted to every Space's default role. A channel can turn it off for a role or member, and the AppView then drops messages carrying files, including forwarded ones, from anyone who lacks it there.
  
  Editing a role now also needs the role to sit below your own highest role, so moving a role from above you to below you is refused.
- dc4504c: Removes unused dependencies and dead code
- dd4f671: A Space that moves off the Colibri PDS asks its owner to sign in on the new server as soon as the move finishes
- 85dcb40: Owners of a Space hosted on their own PDS can give the AppView that server's rate limit bypass key (`PDS_RATE_LIMIT_BYPASS_KEY`). The AppView checks the key against the server before it stores it, then sends it only to that server and only on calls for that Space. Bridges, history imports and sync for the Space then skip the server's rate limits. History imports for these Spaces run at up to 25 messages per second with bursts of 1,000, configurable with `BRIDGE_IMPORT_RATE_WITH_KEY` and `BRIDGE_IMPORT_BURST_WITH_KEY`. When the server stops accepting the key, the AppView marks it as stopped working and stops sending it. Hosting details show the key's state without revealing the key.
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
  - @colibri-social/projections@1.19.5
  - @colibri-social/space@0.13.5

## 2.21.12

### Patch Changes

- 0bcc575: Drop links and open channels for deleted channels when a bridge registration is updated, so admins can save bridge settings after deleting a linked channel.
- Updated dependencies [eae0f34]
  - @colibri-social/appview-db@0.29.3
  - @colibri-social/projections@1.19.4

## 2.21.11

### Patch Changes

- 9e0e919: Allow bridge links to voice channels and list voice channels whose chat a newly joined member can read.
- 7f4ae67: A Space host that doesn't answer in time now gets a 504 `UpstreamTimeout` reply, which bridges retry. It used to get a 500. Bridged messages still post when the Space's host has lost the author's cached avatar, just without the avatar, and the bridge uploads the avatar again after a failed replacement. Removing a Space's picture or banner works when the host has lost the other image. Other writes that refer to a missing file answer 400 `BlobNotFound`. A failed profile cache write no longer fails `actor.getProfile`, and `community.listMigratable` reads legacy communities eight at a time.
- 24912ae: History imports back off when a Space host rate limits a community. The AppView answers a host's rate limit with a 429 and a `Retry-After` header, and stops calling that host for the community until the wait passes. Bridge rate limits carry `Retry-After` too. Imports are budgeted per community at 50 messages, refilling 0.4 a second, and bridge blob uploads at 20, refilling 0.5 a second.
  
  The bridge holds every write for a community until its `Retry-After` or `ratelimit-reset` passes. It retries rate-limited attachment and avatar uploads, so imported history keeps its files. Waits with a retry hint don't count toward a backfill's retries. A bridge runs one history import per community at a time, and three at most (`maxConcurrentBackfills`). The Discord connector logs `discord.rateLimited` when Discord holds a request.
- 4d12185: The AppView sends far fewer requests to Space hosts. A Space with no write for 30 minutes (`SYNC_IDLE_AFTER_SECONDS`) stops renewing its notify registration and is swept once an hour (`SYNC_IDLE_SWEEP_SECONDS`). The first write after the registration lapses still reaches the AppView through the host's expiry notice, which re-registers the Space and catches up. Set `SYNC_IDLE_AFTER_SECONDS=0` to keep every registration renewed.
  
  `PDS_LOCAL_URL` sends calls for `PDS_URL` to a local address, so a node running next to its PDS skips the public network. When the local address can't be reached, calls go to `PDS_URL` for a minute before the AppView tries the local address again. The main node's compose file joins the AppView to the PDS's Docker network (`PDS_NETWORK`) and points `PDS_LOCAL_URL` at `http://pds:3000`.
  
  History imports write each request to the Space host in one commit, and fall back to one write per message when the host refuses the batch.
- Updated dependencies [9e0e919]
- Updated dependencies [7f4ae67]
- Updated dependencies [24912ae]
- Updated dependencies [4d12185]
  - @colibri-social/lexicons@2.50.1
  - @colibri-social/space@0.13.4
  - @colibri-social/projections@1.19.3

## 2.21.10

### Patch Changes

- 0a78188: Invitations accept an optional `skipApproval` flag. Redeeming an invitation with the flag admits the user directly, even when the community requires approval to join. `createInvitation` needs the `approval.manage` permission to set it, and `invitationView` returns it.
- Updated dependencies [0a78188]
  - @colibri-social/lexicons@2.50.0
  - @colibri-social/appview-db@0.29.2
  - @colibri-social/projections@1.19.2

## 2.21.9

### Patch Changes

- d8f512b: Messages migrated from legacy communities no longer break `channel.listSummaries`. Community migration writes role and channel mentions as record keys, and message views reduce stored legacy role URIs to their key. When the default community doesn't exist, the AppView logs `defaultCommunity.missing` once and checks again every 10 minutes. A failed join for one user is retried after 5 minutes instead of on every request.
- Updated dependencies [b1d071c]
- Updated dependencies [816acef]
- Updated dependencies [8a75c8c]
- Updated dependencies [489f892]
  - @colibri-social/appview-db@0.29.1
  - @colibri-social/lexicons@2.49.0
  - @colibri-social/space@0.13.3
  - @colibri-social/projections@1.19.1

## 2.21.8

### Patch Changes

- 1f14c06: Creating or reconnecting a Space on your own account works on PDSes that enforce space permissions. The sign-in asks for a new host permission set that covers the Space's own records, plus access to its emoji.
- Updated dependencies [5537578]
- Updated dependencies [c379be5]
- Updated dependencies [1f14c06]
- Updated dependencies [f0b4a91]
- Updated dependencies [3ebf0f6]
  - @colibri-social/lexicons@2.48.0
  - @colibri-social/projections@1.19.0
  - @colibri-social/space@0.13.2
  - @colibri-social/appview-db@0.29.0

## 2.21.7

### Patch Changes

- 55a81b7: Fixes a migrated community disappearing when its legacy icon was larger than 1 MB. The migration now leaves out an icon or banner over the size limit and reports a warning, and `colibri-migrate --only <step>` reruns a single migration step for a community.

## 2.21.6

### Patch Changes

- Updated dependencies [96fab4c]
  - @colibri-social/appview-db@0.28.2
  - @colibri-social/projections@1.18.6

## 2.21.5

### Patch Changes

- Updated dependencies [6a4e033]
- Updated dependencies [b2a3f60]
  - @colibri-social/lexicons@2.47.1
  - @colibri-social/projections@1.18.5

## 2.21.4

### Patch Changes

- Updated dependencies [6b0ddca]
  - @colibri-social/lexicons@2.47.0
  - @colibri-social/projections@1.18.4

## 2.21.3

### Patch Changes

- Updated dependencies [f309abb]
  - @colibri-social/identity@0.6.1
  - @colibri-social/space@0.13.1
  - @colibri-social/projections@1.18.3

## 2.21.2

### Patch Changes

- Updated dependencies [db99a15]
  - @colibri-social/appview-db@0.28.1
  - @colibri-social/projections@1.18.2

## 2.21.1

### Patch Changes

- Updated dependencies [5e5d3b2]
  - @colibri-social/lexicons@2.46.1
  - @colibri-social/projections@1.18.1

## 2.21.0

### Minor Changes

- fad7d26: Publish a `social.colibri.beta.community.host` record naming this AppView in every community it creates or adopts, and backfill it on startup for communities it already manages. Host OAuth sign-ins now also ask to write that record

### Patch Changes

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
  - @colibri-social/projections@1.18.0
  - @colibri-social/space@0.13.0
  - @colibri-social/identity@0.6.0

## 2.20.5

### Patch Changes

- Updated dependencies [dae5858]
  - @colibri-social/appview-db@0.27.1
  - @colibri-social/projections@1.17.6

## 2.20.4

### Patch Changes

- Updated dependencies [5cb9f7b]
  - @colibri-social/appview-db@0.27.0
  - @colibri-social/projections@1.17.5

## 2.20.3

### Patch Changes

- dbd18da: Move to the `0.0.0-spaces-alpha-20261124235736` atproto packages, which address spaces as `at:space/{did}/{type}/{skey}`, drop the `legacySpaceUris` feature and `LEGACY_SPACE_URIS`, rewrite stored `at://{did}/space/...` URIs to the new form, and keep indexing records that still embed the old form
- Updated dependencies [dbd18da]
  - @colibri-social/appview-db@0.26.1
  - @colibri-social/lexicons@2.45.0
  - @colibri-social/projections@1.17.4
  - @colibri-social/space@0.12.1

## 2.20.2

### Patch Changes

- Updated dependencies [c8bfd4b]
  - @colibri-social/lexicons@2.44.0
  - @colibri-social/projections@1.17.3

## 2.20.1

### Patch Changes

- Updated dependencies [ff95f38]
  - @colibri-social/lexicons@2.43.0
  - @colibri-social/projections@1.17.2

## 2.20.0

### Minor Changes

- 6cd05d3: Open-channel bridges get the same events and actions as linked rooms.
  
  **Breaking changes in `@colibri-social/bridge-core`:**
  
  - `NetworkConnector` is split into `Connector` (`platform`, `start`, `stop`) and `RelayConnector`, which adds `listRooms` and `sendMessage`. A connector that only works in open channels implements `OpenChannelConnector` and skips both.
  - `receiveChannelMessage` is replaced by `openMessage`, which receives the author with their `standing` (member, owner, roles, permissions), `replyTo`, `attachments`, `embeds`, `forward` and the message's `did` and `rkey`.
  - `BridgeContext.reply()` is replaced by `openEmit()`. It posts, edits, deletes and hides messages, adds and removes reactions, and creates, renames and deletes threads in open channels. Posted authors can have an avatar. It returns the new record key and any attachments it could not upload.
  - `ColibriClient.listMessages` takes an options object and returns `{ messages, cursor }`.
  - `OutboundMessage` and `OutboundEdit` carry `embeds`.
  
  **New in `@colibri-social/bridge-core`:**
  
  - Optional open-channel callbacks `openEditMessage`, `openDeleteMessage`, `openRemoveMessage` (a moderator hid the message), `openAddReaction`, `openRemoveReaction`, `openCreateThread`, `openUpdateThread`, `openDeleteThread` and `openChannelsChanged` (the bridge was installed or removed, or its open channels changed).
  - Threads under open channels are subscribed and delivered with `thread` set.
  - `BridgeContext` gains `openChannels()`, `message()`, `history()` and `member()`.
  - Attachments carry `alt` and `spoiler` both ways, plus `size`, `width` and `height` outbound. Dropped attachments are logged as `bridge.attachment.dropped`.
  - Frames for the bridge's own open-channel deletes, hides and threads are not delivered back to it.
  
  **`@colibri-social/bridge-discord`:** alt text and spoilers carry across both ways. Colibri link previews that Discord can't unfurl are sent as embeds, on edits too.
  
  **AppView and lexicons:**
  
  - New query `social.colibri.beta.bridge.getMember` returns an account's membership, ownership, roles and effective permissions, optionally for one channel.
  - `social.colibri.beta.bridge.createThread` accepts open channels.
  - Bridges can call `social.colibri.beta.thread.listThreads` with a `channel` and `getThread` for threads they may read. `listMessages` includes thread views for those threads. `permissionBridge` covers `getMember`, `listThreads` and `getThread`.
  - A bridge's message posts, edits, deletes and reaction adds stream one frame each. The pipeline no longer repeats the frame the bridge route already announced. Bridge message delete frames include `subjectUri`.
  - Bridge lexicon descriptions and `ChannelNotLinked` errors name linked or open channels.
  - `social.colibri.beta.bridge.install` accepts a bridge whose DID document has no `#atproto_pds` service, such as one from `bridgeDidDocument()`. It resolves the bridge with the new `IdentityResolver.resolveServiceIdentity`, which needs only a signing key.
  - `snowglobe.yml` has a `bridge` app with the DID `did:web:bridge.app.colibri.local.snowglobe.at`, and `pnpm dev:bridge:snowglobe` runs the bridge on the local network.

### Patch Changes

- Updated dependencies [6cd05d3]
- Updated dependencies [1a985c7]
  - @colibri-social/lexicons@2.42.0
  - @colibri-social/identity@0.5.0
  - @colibri-social/projections@1.17.1

## 2.19.1

### Patch Changes

- Updated dependencies [9e7d1d7]
  - @colibri-social/identity@0.4.1

## 2.19.0

### Minor Changes

- 0d28440: Bridges that set up rooms with commands, such as Lightning, can connect to a community without a pairing code. `social.colibri.beta.bridge.install` takes a community and the bridge's handle or DID and writes a registration with platform `external`, the community DID as its remote space, and no linked or open channels. It answers `BridgeNotFound` when the handle or DID doesn't resolve and `AlreadyRegistered` when the bridge is already installed.
  
  Registrations gain an optional `channels` list of open channels, set through `bridge.update`. A bridge may read, subscribe to and post in an open channel and in its unrestricted threads without a room on the other service. `links` keep working as before.
  
  `social.colibri.beta.bridge.listChannels` lists a community's text channels that every member can read to the bridge holding the registration, with `viewer.canRead` and `viewer.canPost` set for the channels open to it. `permissionBridge` includes it, and `permissionCommunity` includes `bridge.install`. In `@colibri-social/bridge-core`, `ColibriClient.listChannels` calls it and `BridgeContext` gains `channels(community, registration)`.
  
  A bridge-core connector that implements `receiveChannelMessage` hears every new message in the open channels of its enabled registrations, as `OpenChannelMessage` with the author and the text as markdown. It skips edits, imported history and the bridge's own posts. `BridgeContext.reply()` posts in an open channel under a remote author's name, optionally as a reply to a message, and returns the new record key.
- 7c3c39c: Posting in a voice channel's chat needs `message.send` and `voice.chat`, so a channel override that denies `message.send` makes the chat read-only while members keep reacting. `voice.chat` controls reading the chat, and joining the call still needs `voice.connect`. A voice channel's legacy posting allow list restricts joining, chat posting and reactions. The new `canConnect` check replaces `canPost` for joining a call.

### Patch Changes

- Updated dependencies [0d28440]
  - @colibri-social/lexicons@2.41.0
  - @colibri-social/appview-db@0.26.0
  - @colibri-social/projections@1.17.0

## 2.18.0

### Minor Changes

- 6cf84e8: Add the `message.react` channel permission. It controls adding and removing reactions apart from `message.send`, so members can react in channels where they can't post. Every member holds it by default, existing Spaces get it on their default role, and channel and category overrides can allow or deny it. Reacting in a voice channel's chat also needs `voice.chat`. A channel's legacy posting allow list applies to reactions too. Projection admission checks each collection in a change on its own.
  
  Unfurl Klipy GIF page links through the Klipy items API. `embed.defs#gifView` gains optional `videoUrl` and `mimeType` fields for GIFs served as video, and saved GIF favorites keep both fields.

### Patch Changes

- Updated dependencies [6cf84e8]
  - @colibri-social/lexicons@2.40.0
  - @colibri-social/appview-db@0.25.2
  - @colibri-social/projections@1.16.4

## 2.17.5

### Patch Changes

- 38bbf47: Create the profile space of new and migrated Spaces as a managed space that only members can read. Non-members still get the name, description and images from the AppView. The AppView no longer switches existing profile spaces to public reads on startup. The workspace uses pnpm 12.21.0
- Updated dependencies [38bbf47]
  - @colibri-social/lexicons@2.39.2
  - @colibri-social/projections@1.16.3

## 2.17.4

### Patch Changes

- c1f957d: Fixes a server error when a bridge reports its room list twice at the same time

## 2.17.3

### Patch Changes

- Updated dependencies [bb5fbb6]
  - @colibri-social/lexicons@2.39.1
  - @colibri-social/projections@1.16.2

## 2.17.2

### Patch Changes

- Updated dependencies [c35ee92]
  - @colibri-social/appview-db@0.25.1
  - @colibri-social/projections@1.16.1

## 2.17.1

### Patch Changes

- 1e1ed11: `social.colibri.beta.community.listMigratable` leaves out legacy communities stored in their owner's repo. `legacyCandidates` no longer lists the actor's own repo for them.

## 2.17.0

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

### Patch Changes

- Updated dependencies [919ce39]
- Updated dependencies [e7543ed]
- Updated dependencies [61e8260]
- Updated dependencies [61e8260]
- Updated dependencies [6c5818a]
  - @colibri-social/appview-db@0.25.0
  - @colibri-social/lexicons@2.39.0
  - @colibri-social/projections@1.16.0

## 2.16.0

### Minor Changes

- 4bcbcf0: Adds voice permissions that admins can set per role and per channel. Every member keeps them by default.
  
  - `voice.speak`: members without it stay muted. Their screen share sound still plays.
  - `voice.listen`: members without it can't hear the call. Cameras and screen shares still show.
  - `voice.camera` and `voice.screenshare`: members without them can't turn on their camera or share their screen.
  - `voice.chat`: members without it can't read or post in the voice channel's text chat.
  
  When an admin changes these mid-call, the AppView applies them right away, stops any camera or screen share the member lost, and tells their client. A moderator unmute never lifts a mute that comes from a missing permission.
  
  The Members role of every Space gains the five permissions once at startup. Removing them later sticks. Spaces whose credentials are missing keep their current Members role until the owner signs in again.
  
  Lexicons:
  - `social.colibri.beta.voice.defs#joined` lists the member's voice permissions in `permissions`.
  - New `social.colibri.beta.voice.defs#permissionsChanged` frame with the updated list.
  - `social.colibri.beta.voice.defs#moved` carries the destination's `channelView` in `view`, and in `after` the nearest channel before it in its category that the member can read.
  - `serverMuted` and `serverDeafened` also cover a missing `voice.speak` or `voice.listen`.
  
  `@colibri-social/community` adds `voiceCapabilities` and `voicePermissionKeys`. `@colibri-social/voice` adds `VoiceSfu.setRestriction`, `restrictionOf` and `moderationOf`.

### Patch Changes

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
- Updated dependencies [bc5e956]
- Updated dependencies [c9104d3]
- Updated dependencies [3b3b2b7]
- Updated dependencies [4bcbcf0]
- Updated dependencies [4bcbcf0]
  - @colibri-social/appview-db@0.24.0
  - @colibri-social/lexicons@2.38.0
  - @colibri-social/identity@0.4.0
  - @colibri-social/space@0.12.0
  - @colibri-social/projections@1.15.4

## 2.15.3

### Patch Changes

- Updated dependencies [7447c85]
  - @colibri-social/appview-db@0.23.1
  - @colibri-social/projections@1.15.3

## 2.15.2

### Patch Changes

- Updated dependencies [aadf535]
- Updated dependencies [75c544f]
- Updated dependencies [1205701]
- Updated dependencies [573ec8e]
- Updated dependencies [070ae7a]
- Updated dependencies [43899d5]
  - @colibri-social/appview-db@0.23.0
  - @colibri-social/projections@1.15.2

## 2.15.1

### Patch Changes

- 19be678: Update Spaces support to the November 5 alpha (`0.0.0-spaces-alpha-20261105160032`). STAR archives from `getRepo` use the new control-byte framing through the `@atproto/space` helpers, so the AppView needs a PDS on the same alpha. `@atproto/star` is pinned to the alpha build, because its caret range otherwise resolves to a broken `0.0.0-stage` release. The vendored atproto space lexicons move to `704b9e2a`, which adds `RepoTakendown` and `RepoDeactivated` to `getSpaceCredential` and `listRepos`. A suspended space keeps its synced data and retries, as before.
- Updated dependencies [aea9292]
- Updated dependencies [19be678]
  - @colibri-social/lexicons@2.37.0
  - @colibri-social/appview-db@0.22.0
  - @colibri-social/space@0.11.1
  - @colibri-social/identity@0.3.2
  - @colibri-social/projections@1.15.1

## 2.15.0

### Minor Changes

- e3aa164: Address reactions and replies by full record URI. `social.colibri.beta.reaction` gains an optional `uri` and `social.colibri.beta.message` an optional `parentUri`, next to the existing `target` and `parent` references. The projections read the URI first and fall back to the reference when the URI is missing, unparseable, in another space, or in another collection. `bridge.addReaction` takes an optional `uri`, and `bridge.postMessage` and `bridge.importMessages` take an optional `parentUri`. Records the community writes for a bridge carry both forms.
  
  `reactionEvent` gains `uri` for the target message and `reaction` for the reaction record itself, and its `target` now follows the URI when the record has one. Deleting a reaction record now publishes a `reactionEvent` with `event: "delete"`. A `messageEvent` delete carries `subjectUri`. `RecordDelete` in `@colibri-social/space-sync` carries the removed record's `previous` value when the store held it. `@colibri-social/space` adds `sameSpaceRecordPointer`, `tryParseSpaceRecordUri` and `trySpaceRecordUri`.

### Patch Changes

- Updated dependencies [d52006b]
- Updated dependencies [9d42e5c]
- Updated dependencies [e3aa164]
- Updated dependencies [e3aa164]
  - @colibri-social/lexicons@2.36.0
  - @colibri-social/appview-db@0.21.0
  - @colibri-social/projections@1.15.0
  - @colibri-social/space@0.11.0

## 2.14.0

### Minor Changes

- b3f77f4: Update Spaces support to the October 29 alpha (`0.0.0-spaces-alpha-20261029171913`). The vendored atproto lexicons move to `5d88b414` and replace `com.atproto.simplespace` with the `com.atproto.space` lifecycle methods and the `memberspace`, `managedspace` and `personalspace` policies. `PdsClient.createSpace` and `updateSpace` take a single `policy`, built with `memberspacePolicy` or `managedspacePolicy`. Community profile spaces are created as a member space with `publicRead`, and every other community space as a managed space. The AppView serves `com.atproto.managedspace.checkUserAccess`, treats `SpaceNotFound` from `getSpaceCredential` as a refusal, and on startup moves existing profile spaces to the public member space policy.

### Patch Changes

- Updated dependencies [7480051]
- Updated dependencies [a6eb9be]
- Updated dependencies [b3f77f4]
  - @colibri-social/lexicons@2.35.0
  - @colibri-social/space@0.10.0
  - @colibri-social/projections@1.14.2

## 2.13.2

### Patch Changes

- Updated dependencies [4ab879d]
- Updated dependencies [f583cda]
  - @colibri-social/projections@1.14.1
  - @colibri-social/lexicons@2.34.0
  - @colibri-social/appview-db@0.20.1

## 2.13.1

### Patch Changes

- ea8de44: Leave legacy messages dated more than 15 minutes ahead of the import out of a migrated Space's history.
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
  - @colibri-social/projections@1.14.0
  - @colibri-social/appview-db@0.20.0
  - @colibri-social/lexicons@2.33.0

## 2.13.0

### Minor Changes

- 73d1143: Let owners host a community on an account of their own through OAuth, and move a community account off this AppView's PDS. `social.colibri.beta.community.authorizeHost` starts a sign-in as the community account, which adopts it as a new community or reconnects an existing one, and `getHostAuthorization` reports the outcome. `getHosting` tells administrators where the account lives and whether the AppView needs a new sign-in. `handOverHost` sets the owner's email on an account this AppView hosts and returns a new password that works for 60 minutes, after which the AppView replaces it unless the account moved. A community whose account moved to another server asks for a sign-in again, and its password is no longer reset on this AppView's PDS. Host sign-in needs `HOST_OAUTH_PRIVATE_KEY`, and `HOST_OAUTH_RETURN_URL` sets where the browser lands afterwards. The permission set for managing communities includes the four new methods.

### Patch Changes

- 7097dbf: Refuse a message whose record key isn't a TID, or whose record key or `createdAt` is more than 15 minutes ahead of the server clock. Refuse a newly created message whose record key is more than 24 hours older than the commit that created it, except for history a bridge imported. A thread's last activity never moves past the server clock. Add `pnpm --filter @colibri-social/appview purge-future-messages`, which lists projected messages dated more than 15 minutes ahead and the thread activity it would rewind, and deletes them with `--apply`.
- Updated dependencies [3116a04]
- Updated dependencies [a3a2f09]
- Updated dependencies [7097dbf]
- Updated dependencies [7097dbf]
- Updated dependencies [73d1143]
  - @colibri-social/appview-db@0.19.0
  - @colibri-social/identity@0.3.1
  - @colibri-social/projections@1.13.6
  - @colibri-social/lexicons@2.32.0
  - @colibri-social/space@0.9.0

## 2.12.2

### Patch Changes

- Updated dependencies [dd7a07e]
  - @colibri-social/lexicons@2.31.0
  - @colibri-social/projections@1.13.5

## 2.12.1

### Patch Changes

- Updated dependencies [aea592c]
- Updated dependencies [0b325da]
  - @colibri-social/lexicons@2.30.0
  - @colibri-social/projections@1.13.4
  - @colibri-social/appview-db@0.18.1
  - @colibri-social/space@0.8.0
  - @colibri-social/identity@0.3.0

## 2.12.0

### Minor Changes

- 817469f: Run legacy community migrations as resumable background jobs that copy bans, serve legacy message history read-only in the migrated channels, mark that history as read for every member and retire the legacy community record when done. A community whose account this AppView can't sign in to moves into a newly provisioned account built from its public records, and its legacy record stays as it is

### Patch Changes

- Updated dependencies [817469f]
- Updated dependencies [817469f]
- Updated dependencies [dc2a71b]
- Updated dependencies [817469f]
- Updated dependencies [dc2a71b]
  - @colibri-social/appview-db@0.18.0
  - @colibri-social/lexicons@2.29.0
  - @colibri-social/projections@1.13.3

## 2.11.5

### Patch Changes

- Updated dependencies [5fd5282]
  - @colibri-social/lexicons@2.28.0
  - @colibri-social/projections@1.13.2

## 2.11.4

### Patch Changes

- Updated dependencies [42b0ba6]
- Updated dependencies [572ef3b]
  - @colibri-social/identity@0.2.2
  - @colibri-social/lexicons@2.27.0
  - @colibri-social/projections@1.13.1

## 2.11.3

### Patch Changes

- Updated dependencies [cb51fa0]
  - @colibri-social/lexicons@2.26.0
  - @colibri-social/appview-db@0.17.0
  - @colibri-social/projections@1.13.0

## 2.11.2

### Patch Changes

- Updated dependencies [daa5699]
  - @colibri-social/lexicons@2.25.0
  - @colibri-social/appview-db@0.16.0
  - @colibri-social/projections@1.12.2

## 2.11.1

### Patch Changes

- Updated dependencies [8eba18b]
- Updated dependencies [8eba18b]
  - @colibri-social/lexicons@2.24.0
  - @colibri-social/projections@1.12.1
  - @colibri-social/appview-db@0.15.1

## 2.11.0

### Minor Changes

- 54abd78: Threads can be closed and locked. `social.colibri.beta.thread.update` accepts `closed` and `locked`, and thread views carry `closedAt`, `locked` and the new `canEdit`, `canClose`, `canDelete` and `canLock` viewer flags. The member who opened a thread can rename, close, reopen and delete it while they can still read it. Members with `thread.manage` can do all of that on any thread and can lock it, which leaves writing to them alone. A new message in a closed thread reopens it.

### Patch Changes

- Updated dependencies [54abd78]
- Updated dependencies [54abd78]
  - @colibri-social/lexicons@2.23.0
  - @colibri-social/appview-db@0.15.0
  - @colibri-social/projections@1.12.0

## 2.10.0

### Minor Changes

- 384edf8: Every community has a Members role that everyone holds from the moment they join, so members can start threads. It can be edited but not deleted or taken away from anyone, it can't be mentioned, and communities and members missing it get it back automatically

### Patch Changes

- Updated dependencies [384edf8]
- Updated dependencies [384edf8]
  - @colibri-social/lexicons@2.22.0
  - @colibri-social/appview-db@0.14.0
  - @colibri-social/projections@1.11.0
  - @colibri-social/space@0.7.0

## 2.9.2

### Patch Changes

- Updated dependencies [3e21750]
  - @colibri-social/lexicons@2.21.0
  - @colibri-social/projections@1.10.1

## 2.9.1

### Patch Changes

- Updated dependencies [d2236e7]
- Updated dependencies [d2236e7]
  - @colibri-social/lexicons@2.20.0
  - @colibri-social/appview-db@0.13.0
  - @colibri-social/projections@1.10.0

## 2.9.0

### Minor Changes

- 56da297: Communities can have custom emoji and emoji packs. They're stored as Bluemoji records in the community's own repo, any repo's emoji can be listed with `emoji.getCatalog`, and changes reach clients live through `emojiEvent`.

### Patch Changes

- Updated dependencies [56da297]
  - @colibri-social/lexicons@2.19.0
  - @colibri-social/appview-db@0.12.0
  - @colibri-social/space@0.6.0
  - @colibri-social/projections@1.9.4

## 2.8.4

### Patch Changes

- Updated dependencies [bf32399]
- Updated dependencies [25670ca]
- Updated dependencies [8e4e6c1]
- Updated dependencies [bf32399]
  - @colibri-social/lexicons@2.18.0
  - @colibri-social/appview-db@0.11.0
  - @colibri-social/projections@1.9.3

## 2.8.3

### Patch Changes

- Updated dependencies [9034d25]
- Updated dependencies [9034d25]
- Updated dependencies [58b7b76]
  - @colibri-social/lexicons@2.17.0
  - @colibri-social/projections@1.9.2

## 2.8.2

### Patch Changes

- Updated dependencies [3f9768e]
  - @colibri-social/lexicons@2.16.0
  - @colibri-social/projections@1.9.1

## 2.8.1

### Patch Changes

- Updated dependencies [ac08881]
- Updated dependencies [ac08881]
  - @colibri-social/lexicons@2.15.0
  - @colibri-social/appview-db@0.10.0
  - @colibri-social/projections@1.9.0

## 2.8.0

### Minor Changes

- d698add: Adds ownership transfer, category permissions and a custom emoji facet. The new `community.transferOwnership` procedure gives a member every protected owner role the caller holds and then removes those roles from the caller, who keeps their other roles. The category record, `category.create`, `category.update` and the category view gain `ownerOnly`, `allowedRoles`, `allowedMembers`, `visibleToRoles` and `visibleToMembers`, and the view adds `private`. A channel in a category inherits the category's read audience unless it sets its own `visibleToRoles` or `visibleToMembers`, and inherits its posting rules unless it sets its own `ownerOnly`, `allowedRoles` or `allowedMembers`. Space credentials, channel lists and live events all follow the inherited rules. The rich text facet gains `#customEmoji`, which points at an emoji record by `uri` and `cid` over the emoji's fallback text, and bridged messages keep that fallback text. The community settings record, `community.update` and the community view gain `customEmoji`, which is `all`, `local` or `none`. Message views drop custom emoji facets the community's policy disallows and keep the fallback text under them.

### Patch Changes

- Updated dependencies [d698add]
- Updated dependencies [d698add]
- Updated dependencies [d698add]
  - @colibri-social/lexicons@2.14.0
  - @colibri-social/appview-db@0.9.0
  - @colibri-social/projections@1.8.0

## 2.7.0

### Minor Changes

- 6b3d5ef: Adds role badges and a Space-wide name colour override. A role carries an optional `badge`, either an icon from the client's curated set with an optional colour or an uploaded image of up to 256 KB. `role.create` and `role.update` take an icon badge, `role.update` clears one with `removeBadge`, and the new `role.putBadgeImage` uploads an image badge as the community. Role views return the badge with image badges served through a signed members-space link. The community settings record, `community.create`, `community.update` and the community view gain `overrideUserNameColors`, which hides members' own name colours in chat so only role colours show, and a member without a coloured role gets the default name colour.

### Patch Changes

- ef70f83: Targets the 2026-10-01 atproto Spaces alpha. Space credentials are bound with HTTP Message Signatures and carry the audience of each request, a revoked or rejected credential is replaced once through a fresh delegation, sync follows `spaceRev` and catches up from `listRepos` after a gap, and `createSpace` sends `spaceType`. The vendored space lexicons move to atproto `679724ad`.
- Updated dependencies [8e3c854]
- Updated dependencies [5640cde]
- Updated dependencies [6b3d5ef]
- Updated dependencies [ef70f83]
- Updated dependencies [6b3d5ef]
  - @colibri-social/appview-db@0.8.0
  - @colibri-social/lexicons@2.13.0
  - @colibri-social/identity@0.2.1
  - @colibri-social/projections@1.7.0
  - @colibri-social/space@0.5.0

## 2.6.1

### Patch Changes

- 326c689: Adds `bridge.leave` and `bridge.replaceAvatar`, so a bridge revokes its registration when a Discord server removes it, purges its local data for revoked registrations, and swaps a changed avatar on the author's earlier bridged records
- Updated dependencies [326c689]
  - @colibri-social/lexicons@2.12.1
  - @colibri-social/projections@1.6.1

## 2.6.0

### Minor Changes

- 6e75d20: Adds bridges that relay channels, their threads, mentions, forwards and optionally moderation between a community and another chat service, starting with Discord, and can import a channel's earlier history, and indexes a message or reaction only when its author may post in that channel

### Patch Changes

- Updated dependencies [6e75d20]
- Updated dependencies [c80c110]
- Updated dependencies [d8e32d1]
  - @colibri-social/appview-db@0.7.0
  - @colibri-social/identity@0.2.0
  - @colibri-social/lexicons@2.12.0
  - @colibri-social/projections@1.6.0
  - @colibri-social/space@0.4.0

## 2.5.2

### Patch Changes

- Updated dependencies [1ed3c64]
  - @colibri-social/lexicons@2.11.0
  - @colibri-social/appview-db@0.6.0
  - @colibri-social/space@0.3.0
  - @colibri-social/projections@1.5.1

## 2.5.1

### Patch Changes

- Updated dependencies [4a7247d]
- Updated dependencies [b6f4239]
  - @colibri-social/lexicons@2.10.0
  - @colibri-social/appview-db@0.5.0
  - @colibri-social/projections@1.5.0

## 2.5.0

### Minor Changes

- 58aea35: Give the owner role every permission, including ones added after the community was made: permission checks now treat the protected role the way they already treated the community itself, and a sweep at startup writes any missing permissions back onto the record
- 58aea35: Serve threads: a thread space projects to its own table, access follows the parent channel and the thread's own visibility, and the thread methods create, rename, repoint, delete and move messages between spaces. Notifications now check that the recipient may read the space, which stops a mention in a private channel or thread reaching someone outside it.

### Patch Changes

- Updated dependencies [58aea35]
- Updated dependencies [58aea35]
  - @colibri-social/lexicons@2.9.1
  - @colibri-social/appview-db@0.4.0
  - @colibri-social/projections@1.4.0

## 2.4.1

### Patch Changes

- Updated dependencies [305fd99]
  - @colibri-social/lexicons@2.9.0
  - @colibri-social/projections@1.3.5

## 2.4.0

### Minor Changes

- d7c4b6f: Stop invitations from bypassing join approval

### Patch Changes

- Updated dependencies [64d9500]
- Updated dependencies [d7c4b6f]
  - @colibri-social/appview-db@0.3.0
  - @colibri-social/identity@0.1.0
  - @colibri-social/lexicons@2.8.0
  - @colibri-social/projections@1.3.4

## 2.3.2

### Patch Changes

- Updated dependencies [eebf5ef]
  - @colibri-social/lexicons@2.7.0
  - @colibri-social/appview-db@0.2.1
  - @colibri-social/projections@1.3.3

## 2.3.1

### Patch Changes

- Updated dependencies [bad9064]
  - @colibri-social/lexicons@2.6.0
  - @colibri-social/projections@1.3.2

## 2.3.0

### Minor Changes

- 321e7dc: Tell every member when a community is deleted and drop its data straight away, so it stops being listed and stops being served the moment its owner deletes it instead of lingering until its PDS reports the deletion. Deleting a community now also deletes its channel spaces, and a community whose profile space disappears out of band is reconciled the same way.

### Patch Changes

- Updated dependencies [38dc331]
- Updated dependencies [dc9ea5c]
- Updated dependencies [07d1508]
  - @colibri-social/lexicons@2.5.0
  - @colibri-social/projections@1.3.1

## 2.2.1

### Patch Changes

- a9cea8f: Give a new community a random handle, so provisioning no longer fails on the PDS handle length limit
- a35adfc: Let members with role.manage edit their own roles, granting and revoking any role below their own position
- Updated dependencies [1c863c7]
- Updated dependencies [d175422]
- Updated dependencies [132dd5a]
- Updated dependencies [d2c8938]
  - @colibri-social/lexicons@2.4.0
  - @colibri-social/projections@1.3.0
  - @colibri-social/space@0.2.1

## 2.2.0

### Minor Changes

- 152a8fb: Report progress while migrating a legacy community, find one from read cursors and message history when nothing else names it, and honor a role's per-channel overrides when checking `label.apply`

### Patch Changes

- Updated dependencies [152a8fb]
- Updated dependencies [152a8fb]
- Updated dependencies [152a8fb]
- Updated dependencies [152a8fb]
  - @colibri-social/space@0.2.0
  - @colibri-social/identity@0.0.1
  - @colibri-social/projections@1.2.1
  - @colibri-social/lexicons@2.3.0

## 2.1.0

### Minor Changes

- efcadc8: Make community migration work against a real legacy repo, and give it a picker
- 0e3df75: Record every space in the `spaces` table at the moment it is created, so the sync
  engine can find it

### Patch Changes

- Updated dependencies [efcadc8]
- Updated dependencies [efcadc8]
- Updated dependencies [efcadc8]
- Updated dependencies [efcadc8]
  - @colibri-social/lexicons@2.2.0
  - @colibri-social/projections@1.2.0

## 2.0.1

### Patch Changes

- Updated dependencies [396e6ef]
- Updated dependencies [396e6ef]
  - @colibri-social/lexicons@2.1.0
  - @colibri-social/projections@1.1.0
  - @colibri-social/appview-db@0.2.0

## 2.0.0

### Major Changes

- 229dde3: Make cross-AppView communities discoverable, and let a community bring its own DID

### Minor Changes

- a39c928: Give communities a working picture and banner write path

### Patch Changes

- Updated dependencies [a39c928]
- Updated dependencies [229dde3]
  - @colibri-social/lexicons@2.0.0
  - @colibri-social/appview-db@0.1.0
  - @colibri-social/projections@1.0.1

## 1.0.0

### Major Changes

- 49310eb: Move every Colibri schema to the `social.colibri.beta.*` namespace

### Patch Changes

- Updated dependencies [49310eb]
- Updated dependencies [bd2a38c]
  - @colibri-social/lexicons@1.0.0
  - @colibri-social/space@0.1.1
  - @colibri-social/projections@1.0.0

## 0.0.1

### Patch Changes

- Updated dependencies [42ec07e]
  - @colibri-social/lexicons@0.1.0
  - @colibri-social/space@0.1.0
  - @colibri-social/projections@0.0.1
