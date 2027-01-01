# @colibri-social/bridge-discord

## 0.5.16

### Patch Changes

- 4bb9626: Fixes history imports that stopped at a code block with an overlong language, and messages that never reached Discord because a file was over its upload limit. Such files are now named in the message with a link that works for a limited time
- Updated dependencies [4bb9626]
  - @colibri-social/bridge-core@0.6.19

## 0.5.15

### Patch Changes

- d5038c2: Fixes names with colons showing wide full-width colons on Discord
- Updated dependencies [d5038c2]
  - @colibri-social/bridge-core@0.6.18

## 0.5.14

### Patch Changes

- @colibri-social/bridge-core@0.6.17

## 0.5.13

### Patch Changes

- @colibri-social/bridge-core@0.6.16

## 0.5.12

### Patch Changes

- 1b35d57: Update dependencies to their latest minor and patch versions
- Updated dependencies [5802fd3]
- Updated dependencies [3476cd8]
- Updated dependencies [1b35d57]
  - @colibri-social/bridge-core@0.6.15

## 0.5.11

### Patch Changes

- d9d9092: Improves bridge import tier handling so small Discord servers still get longer history imports. In `@colibri-social/bridge-core`, `historyHorizon` replaces the connector's `countHistory`, and `HistoryCapOptions` takes `tiers` and `memberDays` instead of `days`.
- Updated dependencies [d9d9092]
  - @colibri-social/bridge-core@0.6.14

## 0.5.10

### Patch Changes

- Updated dependencies [d03963d]
  - @colibri-social/bridge-core@0.6.13

## 0.5.9

### Patch Changes

- 95c111e: History imports for large Spaces cover the last 7 days at most. A Space counts as large when the remote server has more than 1,000 members, or when any linked channel has more than 10,000 messages in its requested range. The limits are configurable through the `historyCap` bridge option, and the bridge reports capped Spaces in the `colibri_bridge_backfills_capped` metric.
- Updated dependencies [95c111e]
- Updated dependencies [b8aa336]
  - @colibri-social/bridge-core@0.6.12

## 0.5.8

### Patch Changes

- 67c1939: Messages that a Discord webhook posts under different names, such as PluralKit members, keep their own name and avatar on Colibri
- @colibri-social/bridge-core@0.6.11

## 0.5.7

### Patch Changes

- @colibri-social/bridge-core@0.6.10

## 0.5.6

### Patch Changes

- @colibri-social/bridge-core@0.6.9

## 0.5.5

### Patch Changes

- 5c3e303: Bridges handle a few failures without raising alerts:
  
  - Deleting a message on the other service no longer fails when the Colibri copy is already gone, or when the message came in through another bridge.
  - Avatar changes for one author are sent once, with the newest picture. The bridge uploads the picture again if the Space's host lost it, and retries when the AppView answers with a server error. AppView nodes give the main node more time to finish an avatar change.
  - A history import that loses access to a room halfway reports which permission is missing, and the import alert ignores missing permissions.
  - The stalled import count leaves out imports an admin requested again or whose link was removed.
- Updated dependencies [5c3e303]
  - @colibri-social/bridge-core@0.6.8

## 0.5.4

### Patch Changes

- 01376c9: Bridges report which rooms they lack permissions in, and why a history import failed when the bridge can't see a room or read its earlier messages. The Discord bridge checks the View Channel and Read Message History permissions before importing, refreshes its room list when a role changes, and resumes the import once the permissions are fixed.
- Updated dependencies [01376c9]
  - @colibri-social/bridge-core@0.6.7

## 0.5.3

### Patch Changes

- Updated dependencies [ed7cf53]
  - @colibri-social/bridge-core@0.6.6

## 0.5.2

### Patch Changes

- c5b30eb: Bridged messages from an author whose avatar is larger than 1 MB now post and import without the avatar. The Discord connector requests animated avatars as static images, so they stay under the limit. An oversized avatar used to fail every message from that author and stop a history import at the same batch on every retry
- Updated dependencies [f855444]
- Updated dependencies [3799b4e]
- Updated dependencies [c5b30eb]
- Updated dependencies [dc4504c]
- Updated dependencies [ca427b5]
- Updated dependencies [53a327c]
- Updated dependencies [e001020]
  - @colibri-social/bridge-core@0.6.5

## 0.5.1

### Patch Changes

- fa6b50f: Have bridges report metrics to Grafana, with alerts on a new bridges dashboard.
- Updated dependencies [fa6b50f]
- Updated dependencies [fa6b50f]
  - @colibri-social/bridge-core@0.6.4

## 0.5.0

### Minor Changes

- 952005a: Relay text chat and import message history from Discord voice channels.

### Patch Changes

- 24912ae: History imports back off when a Space host rate limits a community. The AppView answers a host's rate limit with a 429 and a `Retry-After` header, and stops calling that host for the community until the wait passes. Bridge rate limits carry `Retry-After` too. Imports are budgeted per community at 50 messages, refilling 0.4 a second, and bridge blob uploads at 20, refilling 0.5 a second.
  
  The bridge holds every write for a community until its `Retry-After` or `ratelimit-reset` passes. It retries rate-limited attachment and avatar uploads, so imported history keeps its files. Waits with a retry hint don't count toward a backfill's retries. A bridge runs one history import per community at a time, and three at most (`maxConcurrentBackfills`). The Discord connector logs `discord.rateLimited` when Discord holds a request.
- Updated dependencies [7f4ae67]
- Updated dependencies [24912ae]
- Updated dependencies [7ef0290]
  - @colibri-social/bridge-core@0.6.3

## 0.4.12

### Patch Changes

- Updated dependencies [3432ca7]
  - @colibri-social/bridge-core@0.6.2

## 0.4.11

### Patch Changes

- @colibri-social/bridge-core@0.6.1

## 0.4.10

### Patch Changes

- Updated dependencies [7960075]
  - @colibri-social/bridge-core@0.6.0

## 0.4.9

### Patch Changes

- @colibri-social/bridge-core@0.5.9

## 0.4.8

### Patch Changes

- @colibri-social/bridge-core@0.5.8

## 0.4.7

### Patch Changes

- @colibri-social/bridge-core@0.5.7

## 0.4.6

### Patch Changes

- @colibri-social/bridge-core@0.5.6

## 0.4.5

### Patch Changes

- @colibri-social/bridge-core@0.5.5

## 0.4.4

### Patch Changes

- Updated dependencies [06e34d7]
  - @colibri-social/bridge-core@0.5.4

## 0.4.3

### Patch Changes

- @colibri-social/bridge-core@0.5.3

## 0.4.2

### Patch Changes

- @colibri-social/bridge-core@0.5.2

## 0.4.1

### Patch Changes

- @colibri-social/bridge-core@0.5.1

## 0.4.0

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
  - @colibri-social/bridge-core@0.5.0

## 0.3.31

### Patch Changes

- Updated dependencies [0d28440]
  - @colibri-social/bridge-core@0.4.0

## 0.3.30

### Patch Changes

- @colibri-social/bridge-core@0.3.3

## 0.3.29

### Patch Changes

- @colibri-social/bridge-core@0.3.2

## 0.3.28

### Patch Changes

- @colibri-social/bridge-core@0.3.1

## 0.3.27

### Patch Changes

- Updated dependencies [d49a097]
  - @colibri-social/bridge-core@0.3.0

## 0.3.26

### Patch Changes

- @colibri-social/bridge-core@0.2.26

## 0.3.25

### Patch Changes

- @colibri-social/bridge-core@0.2.25

## 0.3.24

### Patch Changes

- 7ce42b9: Bridge timestamps in both directions. A `<t:...>` timestamp from a bridged platform arrives as a `#time` facet with the matching style, and a `#time` facet goes out as a native timestamp. Time references use the `bridge:time/<seconds>:<style>` form.
- Updated dependencies [7ce42b9]
  - @colibri-social/bridge-core@0.2.24

## 0.3.23

### Patch Changes

- Updated dependencies [19be678]
  - @colibri-social/bridge-core@0.2.23

## 0.3.22

### Patch Changes

- @colibri-social/bridge-core@0.2.22

## 0.3.21

### Patch Changes

- @colibri-social/bridge-core@0.2.21

## 0.3.20

### Patch Changes

- @colibri-social/bridge-core@0.2.20

## 0.3.19

### Patch Changes

- @colibri-social/bridge-core@0.2.19

## 0.3.18

### Patch Changes

- @colibri-social/bridge-core@0.2.18

## 0.3.17

### Patch Changes

- @colibri-social/bridge-core@0.2.17

## 0.3.16

### Patch Changes

- @colibri-social/bridge-core@0.2.16

## 0.3.15

### Patch Changes

- @colibri-social/bridge-core@0.2.15

## 0.3.14

### Patch Changes

- @colibri-social/bridge-core@0.2.14

## 0.3.13

### Patch Changes

- @colibri-social/bridge-core@0.2.13

## 0.3.12

### Patch Changes

- @colibri-social/bridge-core@0.2.12

## 0.3.11

### Patch Changes

- @colibri-social/bridge-core@0.2.11

## 0.3.10

### Patch Changes

- @colibri-social/bridge-core@0.2.10

## 0.3.9

### Patch Changes

- @colibri-social/bridge-core@0.2.9

## 0.3.8

### Patch Changes

- @colibri-social/bridge-core@0.2.8

## 0.3.7

### Patch Changes

- @colibri-social/bridge-core@0.2.7

## 0.3.6

### Patch Changes

- Updated dependencies [e23e784]
  - @colibri-social/bridge-core@0.2.6

## 0.3.5

### Patch Changes

- @colibri-social/bridge-core@0.2.5

## 0.3.4

### Patch Changes

- @colibri-social/bridge-core@0.2.4

## 0.3.3

### Patch Changes

- @colibri-social/bridge-core@0.2.3

## 0.3.2

### Patch Changes

- @colibri-social/bridge-core@0.2.2

## 0.3.1

### Patch Changes

- @colibri-social/bridge-core@0.2.1

## 0.3.0

### Minor Changes

- d698add: Lets the other side of a bridge disconnect it. `/colibri disconnect` disconnects a Discord server from Colibri, with an optional `community` option that autocompletes the communities the server is paired with. `BridgeContext` gains `connections()`, which lists a remote space's registrations, and `disconnect()`, which leaves all of them or the one community given and counts a registration already revoked in Colibri as disconnected. Bridge registration views carry an optional `communityName`.

### Patch Changes

- Updated dependencies [d698add]
- Updated dependencies [d698add]
  - @colibri-social/bridge-core@0.2.0

## 0.2.0

### Minor Changes

- 3ab9187: Relays GIFs between Discord and Colibri as inline images.

### Patch Changes

- @colibri-social/bridge-core@0.1.2

## 0.1.1

### Patch Changes

- 326c689: Adds `bridge.leave` and `bridge.replaceAvatar`, so a bridge revokes its registration when a Discord server removes it, purges its local data for revoked registrations, and swaps a changed avatar on the author's earlier bridged records
- Updated dependencies [326c689]
  - @colibri-social/bridge-core@0.1.1

## 0.1.0

### Minor Changes

- 6e75d20: Adds bridges that relay channels, their threads, mentions, forwards and optionally moderation between a community and another chat service, starting with Discord, and can import a channel's earlier history, and indexes a message or reaction only when its author may post in that channel

### Patch Changes

- Updated dependencies [6e75d20]
  - @colibri-social/bridge-core@0.1.0
