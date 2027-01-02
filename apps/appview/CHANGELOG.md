# @colibri-social/appview

## 2.49.33

### Patch Changes

- d1b48c1: Fixes `colibri-admin db switchover` and `db failback` refusing to start because they counted themselves as a running switchover

## 2.49.32

### Patch Changes

- f2365bf: Removes a ping from the inbox, the unread count and the app badge once its message is deleted
- Updated dependencies [f2365bf]
  - @colibri-social/notifications@1.13.29
  - @colibri-social/space-sync@0.10.19

## 2.49.31

### Patch Changes

- 9bbe954: Linked GIFs and images up to 75 MB load in full, and linked media streams through the AppView without being held in memory
- Updated dependencies [9bbe954]
  - @colibri-social/embeds@0.3.4

## 2.49.30

### Patch Changes

- 71830b3: Fixes an error when the same reaction is stored twice at the same moment
- 0c4539d: Requests from another AppView for an account whose repository is gone are refused instead of failing with an internal error
- 107da34: Sentry request tracing is off by default, which saves CPU time on every request. Set `SENTRY_TRACING=true` on a node to turn it on
- 065a40e: Unread markers and mention counts for joined threads in the unread status of a Space
- 8b71faf: Failures of a Space's host are answered as a 502 instead of an internal error
- 21d5c24: Profiles, handles, presence and activity are now looked up at the same time
- 62eb5f2: Fixes an error when a device registers for push notifications twice at the same moment
- d44f97e: Postgres now runs with JIT compilation off by default, which speeds up loading the newest messages in large channel and thread lists. The rollout restarts Postgres once on each node
- 159f62d: `/health` checks the database at most once a second, so frequent probes cost less CPU time
- 337dab5: Image previews of animated AVIF files keep their animation, and links to them report their dimensions
- a08dc8e: Requests to PDSes and other services now identify the AppView with a `colibri-appview` user agent
- 87899ad: A record that a Space's host refuses because of its message link is answered as a 400 instead of an internal error
- Updated dependencies [71830b3]
- Updated dependencies [8b71faf]
- Updated dependencies [62eb5f2]
- Updated dependencies [337dab5]
- Updated dependencies [87899ad]
  - @colibri-social/appview-db@0.29.14
  - @colibri-social/projections@1.19.21
  - @colibri-social/space@0.13.9
  - @colibri-social/notifications@1.13.28
  - @colibri-social/blobs@0.5.13
  - @colibri-social/community@2.21.32
  - @colibri-social/space-sync@0.10.18

## 2.49.29

### Patch Changes

- 3baa379: Fixes messages and images temporarily disappearing after their author moves to another PDS
- 94ebe1f: Fixes the AppView and Postgres staying down after a server reboot when Docker starts before Tailscale
- d5038c2: Bridges catch up after the AppView was unavailable. Events from the other service are saved and sent in order once it is back, and messages, edits, deletions, reactions and threads missed on Colibri are relayed after a reconnect, up to 24 hours back. Sending the same bridged message twice no longer creates a duplicate
- 18bb793: Fixes `colibri-admin rollout restart` leaving a node out of service for 15 minutes and pausing the rollout when the node already runs the current version
- Updated dependencies [d5038c2]
  - @colibri-social/community@2.21.31

## 2.49.28

### Patch Changes

- 7230e80: Records a CPU profile when requests stall for a second or more, and logs the slowest functions as `load.stallProfile`. Set `STALL_PROFILER=false` to turn it off. Link previews and cached profiles are no longer saved while the primary database is unreachable, so an outage doesn't fill the connection pool
- 04286ef: Keeps original images and files of any size on disk after the first request, so nodes stop fetching them from the author's server again once they leave the memory cache. They count toward `BLOB_DISK_ORIGINAL_MAX_BYTES`. Custom emoji used as role icons are now served as small previews
- Updated dependencies [04286ef]
  - @colibri-social/blobs@0.5.12

## 2.49.27

### Patch Changes

- 7911626: Fixes the member list failing to load in a new Space. The Space now shows up for its creator once they are listed as a member
- cd89b6e: Fixes threads on moved messages. You can start a thread on a moved message, every thread that sits with a message moves along with it, and a thread that was moved on its own stays where it is
- d46b6f6: Channel and thread previews skip hidden messages for moderators who turned hidden messages off
- a59f424: Group bridge history imports into one event per channel every few seconds
- Updated dependencies [cd89b6e]
- Updated dependencies [a59f424]
  - @colibri-social/community@2.21.30
  - @colibri-social/lexicons@2.53.2
  - @colibri-social/notifications@1.13.27
  - @colibri-social/projections@1.19.20

## 2.49.26

### Patch Changes

- c077e55: Keeps a message hidden when it was sent and deleted before the sync read it, and keeps a record that was deleted and created again
- 82306c9: Limits the WAL that the primary keeps for an offline replica to 32 GB, so its disk no longer fills up. A replica past the limit can be copied again after its data folder is emptied
- cf0b436: Store the position of new messages with fewer database writes
- 48024db: Caches parsed DID documents, credential keys and Space references
- f363daf: Check for unread messages faster in busy channels
- 0917f92: Load communities faster by keeping their member count in memory
- 08124b9: Signs requests to Space hosts faster
- 32b1da8: Updates move a repository checkout on the server up to the commit the new image was built from, so its compose file and scripts match the image
- c1fa335: Reads the database less often when storing a message or reaction
- 81ceabc: Keep handles visible when the database or the DID directory is briefly unavailable
- 77442a6: Load the channel order of a community faster
- a6825b8: Loads thread updates for all viewers of a community together, and keeps sending them when one viewer fails
- bb8a40f: Fixes moving messages that were already moved. They can go on to another channel or thread, or back to where they came from
- Updated dependencies [c077e55]
- Updated dependencies [48024db]
- Updated dependencies [e2c7b1f]
- Updated dependencies [c1fa335]
- Updated dependencies [a6825b8]
  - @colibri-social/space-sync@0.10.17
  - @colibri-social/identity@0.6.5
  - @colibri-social/space@0.13.8
  - @colibri-social/community@2.21.29
  - @colibri-social/projections@1.19.19
  - @colibri-social/blobs@0.5.11
  - @colibri-social/notifications@1.13.26

## 2.49.25

### Patch Changes

- d11216e: Blocks whole PDSes that carry a `blocked-pds` label from Colibri's labeler. Accounts on them can't sign in and their records aren't indexed.
- 59a903c: Adds `SYNC_THREAD`, which runs sync on its own thread so requests on the main node no longer wait for it
- b398f61: Reports metrics and errors of the sync thread, with `thread="sync"` on its gauges
- bbe8685: Fixes hiding messages in threads and messages moved out of a thread. Hiding or unhiding a moved message now updates the channel or thread it was moved to right away
- 6ff7762: Checks quiet channels for missed messages within about 10 minutes after the main node restarts or changes
- 21aa2f0: Keeps channels up to date when the sync thread crashes or the main node changes while a registration is being renewed
- 2ae66a7: Fix the AppView going down when the sync thread runs out of memory
- 03b3c24: Restarts the sync thread when it crashes, hangs or runs out of memory, so clients on the node stay connected
- 5648060: Keep a renewed Space credential when a host rejects an older one
- f7a14f2: Fix late messages when another node becomes the main node
- b8ae963: Prevent a password reset while a community is handed over to its owner

## 2.49.24

### Patch Changes

- f8fda3c: Allow up to 1,000 members per page in `community.listMembers`, so large Spaces load in fewer requests
- 4af5fc5: Mentioning or replying to someone in a thread keeps them added, and moving a thread keeps its bridge link and removes it for people who can't read the new channel
- fa13a9d: Keep Space hosts signed in when the primary database changes
- 0d2b504: Patches Drizzle to reduce the CPU time spent on building database queries
- 0e1083f: Fix channels and threads staying unread after you mark them as read without opening them, or from a notification. Return the unread status of every channel in Spaces with more than 50 channels
- 245004b: Reduce repeated database lookups while syncing Spaces
- Updated dependencies [f8fda3c]
- Updated dependencies [4af5fc5]
- Updated dependencies [0e1083f]
  - @colibri-social/lexicons@2.53.1
  - @colibri-social/appview-db@0.29.13
  - @colibri-social/notifications@1.13.25
  - @colibri-social/projections@1.19.18
  - @colibri-social/community@2.21.28

## 2.49.23

### Patch Changes

- abae66f: Limit concurrent space sweeps and leave repo hashes in the database
- 35c1d7c: Remember confirmed community host records across restarts
- 29a89b2: Update the voice server to mediasoup 3.34 and measure packet loss per participant
- 5802fd3: Import bridged messages under a nearby record key when the host refuses the original, and count relays that need a Space owner to sign in again apart from failures
- 77844ce: Keep the avatar on earlier bridged messages when someone changes it
- c8da5b2: Keep query values out of logs and error reports
- 425f7d8: Fix notifications failing or going missing in large communities
- 13bc979: Check request signatures faster
- 1c6e030: Speed up credential exchanges with Space hosts
- 13bc979: Stop saving the position of each new message twice
- 3476cd8: Update the AT Protocol packages from alpha builds to stable releases
- 2e64732: Start replica base backups with a fast checkpoint
- 1b35d57: Update dependencies to their latest minor and patch versions
- 13bc979: Load channel and thread lists with fewer database queries
- Updated dependencies [abae66f]
- Updated dependencies [cd26d02]
- Updated dependencies [35c1d7c]
- Updated dependencies [29a89b2]
- Updated dependencies [5802fd3]
- Updated dependencies [77844ce]
- Updated dependencies [425f7d8]
- Updated dependencies [13bc979]
- Updated dependencies [1c6e030]
- Updated dependencies [13bc979]
- Updated dependencies [3476cd8]
- Updated dependencies [a2bc6e2]
- Updated dependencies [7912eca]
- Updated dependencies [1b35d57]
- Updated dependencies [755a8ab]
- Updated dependencies [59256be]
- Updated dependencies [1f09efd]
  - @colibri-social/space-sync@0.10.16
  - @colibri-social/appview-db@0.29.12
  - @colibri-social/projections@1.19.17
  - @colibri-social/voice@0.6.4
  - @colibri-social/community@2.21.27
  - @colibri-social/space@0.13.7
  - @colibri-social/notifications@1.13.24
  - @colibri-social/identity@0.6.4
  - @colibri-social/blobs@0.5.10
  - @colibri-social/lexicons@2.53.0
  - @colibri-social/embeds@0.3.3
  - @colibri-social/telemetry@0.2.1

## 2.49.22

### Patch Changes

- 5dfdb66: Batch notification label and move lookups per Space, cache legacy repo reads for 5 minutes, one query for migration jobs
- a714814: Count loader cache hits and misses by cache and key kind
- 14d193d: Add colibri-admin rollout restart, drains and restarts every node on the stable image for config-only changes
- cb1cef6: Size the primary pool per-node with `DATABASE_WRITE_MAX_CONNECTIONS`, falls back to `DATABASE_MAX_CONNECTIONS`
- dc44cf5: Log origin host and status for embed image and video 502s
- ca87cf6: Checked unread state in one query for a whole page, count moved messages in one query, limit to 8 parallel workers.
- 7d105f3: Drop the separate render limit in `BlobService`
- edff5d7: Sub nodes only forward write hints to the main node, no local space-sync fallback
- 5038c7b: Longer keep-alive for blob fetches, optional PDS_ORIGIN_HOST to reach the PDS without the CDN, blob cache source metric
- 5a8c927: Read polyfill blob lookups from the replica, primary only for blobs the replica has not seen yet
- 410f8ea: Back off per PDS host on rate limits for space-sync and emoji tracking, answer 429 with retry-after, log as warning
- ca87cf6: Less DB reads for notifications, properly handle missing files
- 2ab2a4a: Fence a database that comes back as primary behind a newer one even when the database URL only lists itself, refuse to take main while the local database is behind
- 2c0f768: Cache moved message lookups per Space, cleared on every node when a label lands, label changes no longer revalidate ws and voice connections
- 32bffca: Add `colibri-admin db hosts` to write every Postgres host into each node's DATABASE_URL, point the switchover warning at it
- 32bffca: Look up thread anchors for a message page while it hydrates
- 7273ac8: Batch DB queries for channel previews, unread markers, moved messages. Use pre-checl result in unread check
- Updated dependencies [5dfdb66]
- Updated dependencies [a714814]
- Updated dependencies [e2cb894]
- Updated dependencies [1c207fb]
- Updated dependencies [ca87cf6]
- Updated dependencies [7d105f3]
- Updated dependencies [5038c7b]
- Updated dependencies [410f8ea]
- Updated dependencies [ca87cf6]
- Updated dependencies [2c0f768]
- Updated dependencies [7273ac8]
- Updated dependencies [a714814]
  - @colibri-social/notifications@1.13.23
  - @colibri-social/projections@1.19.16
  - @colibri-social/community@2.21.26
  - @colibri-social/space-sync@0.10.15
  - @colibri-social/blobs@0.5.9

## 2.49.21

### Patch Changes

- 7377472: Refresh cached profiles less often, at most four at a time, read cached profile if present
- a311513: Keeps Space permissions, channels and categories in memory and refreshes them as soon as they change
- 1595430: Size read replica pool per-node with `DATABASE_READ_MAX_CONNECTIONS`, 60 connections by default
- Updated dependencies [a311513]
- Updated dependencies [1595430]
  - @colibri-social/community@2.21.25
  - @colibri-social/notifications@1.13.22
  - @colibri-social/projections@1.19.15
  - @colibri-social/appview-db@0.29.11

## 2.49.20

### Patch Changes

- 5995abc: Thread views no longer load the viewer's permissions again for each thread's latest message
- 7e11cb0: A burst of image requests, such as opening a Space full of avatars and animated emoji, no longer slows down every other request on the node. A node resizes at most two images at a time and has more background threads for lookups and database connections.
- 87b9756: Unread badges load faster for people in many channels, mostly on nodes far from the main database.
- 5e27658: Requests no longer wait on the PLC directory to refresh an hour-old identity, and keep working with the last known identity while the directory is unreachable.
- ebbe365: Nodes keep idle database connections open for five minutes
- 996bc76: Faster first-time emoji lookups, less DB writes, batched requests
- cc778c5: When many requests need the same identity at once, a node asks the PLC directory once and shares the answer.
- fb73f08: A failed profile fetch waits five minutes before it's tried again. Profiles of accounts on the Colibri PDS load over the node's local PDS address.
- ebbe365: The `/health` check now reads from the node's own database
- d99a6c3: Nodes report how many database connections each pool holds and how many requests wait for one, as `colibri_db_pool_clients`.
  
  Slow request traces in Sentry show the database queries and outgoing HTTP calls inside them.
- d95fe34: Unread badges load faster for people with many mentions and replies.
  
  A node's memory use stays steady through bursts of image requests and goes back down after them.
- 56aeacf: A node only stops taking new connections after its event loop stays slow for 15 seconds, and ignores slow starts in its first minute, so a short hiccup no longer moves people to another node.
- 2d2affc: Opening a Space or a channel checks your permissions faster, and unread badges stay quick in channels with many hidden or moved messages.
- 6e3f64b: Nodes cache handle resolution for 10 minutes
- 6e3f64b: Save resolved handles in the background
- Updated dependencies [7e11cb0]
- Updated dependencies [5e27658]
- Updated dependencies [ebbe365]
- Updated dependencies [cc778c5]
- Updated dependencies [ebbe365]
- Updated dependencies [d99a6c3]
- Updated dependencies [d95fe34]
- Updated dependencies [2d2affc]
- Updated dependencies [6e3f64b]
- Updated dependencies [6e3f64b]
  - @colibri-social/blobs@0.5.8
  - @colibri-social/identity@0.6.3
  - @colibri-social/appview-db@0.29.10
  - @colibri-social/community@2.21.24
  - @colibri-social/notifications@1.13.21
  - @colibri-social/projections@1.19.14

## 2.49.19

### Patch Changes

- 79b3f82: A newly registered Space, channel or thread syncs in the urgent lane, ahead of any sweep backlog. New Spaces show their channels right after creation even while a sweep fills the sync queue.
- 64e68b6: A node keeps delivering live events from other nodes when one event takes too long to process. Events that take over a second to process are logged with their kind, so the cause of a stall shows up in the logs.
  
  An overloaded node now hands its traffic to the other nodes. While its event loop lags or its live events from other nodes stop moving, its health check answers 503 so Cloudflare routes requests elsewhere, and it asks connected clients to move their live connection to another node. It takes new connections again once it recovers. The Cloudflare health check also notices a failing node faster.
- a67087c: Adds `emojiPackOrder` to the `social.colibri.beta.actor.settings` record, `putSettings` and the preferences view. It holds the user's own and followed emoji packs in their preferred order, as pack URIs. It defaults to an empty list.
- 8b7ff3e: Read positions are stored per Space. Two Spaces with channels or threads that share a key, such as a legacy community migrated twice, no longer share one read position, and deleting one of them no longer clears the other's.
- d9d9092: Improves bridge import tier handling so small Discord servers still get longer history imports. In `@colibri-social/bridge-core`, `historyHorizon` replaces the connector's `countHistory`, and `HistoryCapOptions` takes `tiers` and `memberDays` instead of `days`.
- Updated dependencies [79b3f82]
- Updated dependencies [a67087c]
- Updated dependencies [8b7ff3e]
- Updated dependencies [d9d9092]
  - @colibri-social/space-sync@0.10.14
  - @colibri-social/lexicons@2.52.1
  - @colibri-social/appview-db@0.29.9
  - @colibri-social/projections@1.19.13
  - @colibri-social/community@2.21.23
  - @colibri-social/notifications@1.13.20

## 2.49.18

### Patch Changes

- 5b6b815: A PDS that publishes its method list counts as serving spaces only when it lists `com.atproto.space.createSpace` next to `com.atproto.space.getDelegationToken`. Members on a PDS with the alpha space methods, such as Blacksky, stay hosted by the AppView.

## 2.49.17

### Patch Changes

- 4ecb498: Sub nodes answer a write they pass on to the main node only once their read replica has replayed it, for up to 2 seconds. The next read on the same node then sees the write. A newly created Space no longer shows `CommunityNotFound` in its channel list.
- b106e1b: Administrators follow the same role hierarchy as everyone else. They can only edit, delete, grant or revoke roles below their own highest role, and only kick, ban or moderate members below them. An administrator can no longer remove their own Administrator permission.
- a4ab307: Creating a private channel or category always keeps it visible to you. When the audience you pick leaves you out, your account is added to it. Changing a channel's or category's overrides, or moving a channel into another category, fails with `SelfLockout` when it would hide the channel from you.
  
  Permission overrides now combine the way Discord's do. Within a channel or category, the default role's override applies first, then the other roles' overrides together, where any role's Allow beats any role's Deny, then your member override. A higher role's Deny no longer hides a lower role's Allow.
- df3300a: Signing in to your own account for a Space now returns you to Colibri right away. Colibri finishes setting up the Space in the background, and `getHostAuthorization` reports `signedIn` meanwhile. A setup that hasn't finished after five minutes reads as failed.
- 350e223: Messages read in the order their Space's host received them. A reply always sits below the message it answers, even when the sender's clock runs behind. Moved messages show up at the bottom of the channel they were moved to and return to their old position when moved back. Replies to a moved message show the message they answer. The Space's host records each message's position in the Space, so another AppView rebuilds the same order. Message views carry the position as `placement`, and read cursors and unread counts follow it.
- 22e06dd: Answers a blob the Space's host rejects as too large with a 400 `BlobTooLarge`, and a failing upstream host or OAuth server with a 502 `UpstreamFailure`. The Grafana "Bridge down" alert fires only when the bridge stops reporting itself up, and the "XRPC errors" alert counts only 500 and 503 responses, with a floor of 500 requests per 15 minutes.
- e71d390: Marking a notification seen with `updateSeenForMessage` sends a read push to your devices with the new badge count. The iOS app badge no longer stays after you read a reply.
- b8aa336: Space icons can be up to 5 MiB and Space banners up to 10 MiB. Bridged author avatars can be up to 5 MiB.
- 661026f: `FEDERATION_ENABLED=false` now only stops other AppViews from acting for their users here. Your users still join and use Spaces on other AppViews, and other AppViews still deliver those Spaces' notifications to them. `describeServer` always lists `federation`.
- 13bb1f1: Creating a Space on your own account finishes faster. Cluster locks reuse pooled database connections, so each call to the account's server no longer opens two new connections to the primary database. Successful adoptions log `hostSignIn.adopted` with their duration.
- Updated dependencies [4ecb498]
- Updated dependencies [b106e1b]
- Updated dependencies [a4ab307]
- Updated dependencies [df3300a]
- Updated dependencies [8e0db2a]
- Updated dependencies [350e223]
- Updated dependencies [e71d390]
- Updated dependencies [b8aa336]
- Updated dependencies [463e463]
- Updated dependencies [350e223]
- Updated dependencies [13bb1f1]
  - @colibri-social/appview-db@0.29.8
  - @colibri-social/community@2.21.22
  - @colibri-social/lexicons@2.52.0
  - @colibri-social/projections@1.19.12
  - @colibri-social/notifications@1.13.19
  - @colibri-social/space@0.13.6
  - @colibri-social/blobs@0.5.7
  - @colibri-social/space-sync@0.10.13

## 2.49.16

### Patch Changes

- 5ac28ad: Half-finished space creations no longer block re-tries. If the space is from the same AppView, we re-do the creation of a half-finished space, if it's from somewhere else, we keep the original data. Signing in to that account a second time or reloading the sign-in page no longer breaks a setup that's still running.

## 2.49.15

### Patch Changes

- 3f10e24: Accounts with the `bot` self-label no longer join the default Space automatically

## 2.49.14

### Patch Changes

- 5fb04b5: Messages and reactions now have rate limits per channel, per Space and across the network, over 1 second, 10 seconds, 30 seconds, 1 minute and 1 hour. A record over a limit isn't shown to anyone. Sending through the AppView answers `RateLimitExceeded` with a `retry-after` header, and the author's own connections get a `rateLimited` frame for a record written straight to their PDS. Clients get the limit table in a `rateLimits` frame on connect and from `social.colibri.beta.server.getRateLimits`.
- 83867dc: A message or reaction refused because its author lacks the permission to post, react or attach stays refused.
- 52cc241: Adds an optional `hideMessages` input to `community.ban` that hides the banned member's messages from the last hour, day, week, or all time
- a174e0a: Presence for an offline or invisible user no longer includes what they're listening to, playing, or watching
- 6802b49: When someone moves your message into a thread, you follow that thread and get its notifications, unless you left it earlier.
- Updated dependencies [5fb04b5]
- Updated dependencies [83867dc]
- Updated dependencies [52cc241]
- Updated dependencies [6802b49]
  - @colibri-social/appview-db@0.29.7
  - @colibri-social/lexicons@2.51.5
  - @colibri-social/projections@1.19.11
  - @colibri-social/community@2.21.21
  - @colibri-social/notifications@1.13.18

## 2.49.13

### Patch Changes

- 0ba58a2: A profile record can mark its account as a bot. `social.colibri.beta.actor.profile` takes a `labels` field with `com.atproto.label.defs#selfLabels`, and the AppView sets `isBot` in profile views when it holds the value `bot`. The lexicons package now includes `com.atproto.label.defs`, vendored from the pinned atproto commit.
- Updated dependencies [0ba58a2]
  - @colibri-social/lexicons@2.51.4
  - @colibri-social/community@2.21.20
  - @colibri-social/notifications@1.13.17
  - @colibri-social/projections@1.19.10

## 2.49.12

### Patch Changes

- b33f63d: Signing in to a Space's own host from the mobile and desktop apps works again. The AppView turned down the app's return link, so the sign-in failed before it opened.
- Updated dependencies [b33f63d]
  - @colibri-social/lexicons@2.51.3
  - @colibri-social/community@2.21.19
  - @colibri-social/notifications@1.13.16
  - @colibri-social/projections@1.19.9

## 2.49.11

### Patch Changes

- 6027aee: Members with the Administrator permission can act on every role and member below the Owner role, including roles at their own level and other administrators. Members without it still need a higher role than the one they change.
- 5c3e303: Bridges handle a few failures without raising alerts:
  
  - Deleting a message on the other service no longer fails when the Colibri copy is already gone, or when the message came in through another bridge.
  - Avatar changes for one author are sent once, with the newest picture. The bridge uploads the picture again if the Space's host lost it, and retries when the AppView answers with a server error. AppView nodes give the main node more time to finish an avatar change.
  - A history import that loses access to a room halfway reports which permission is missing, and the import alert ignores missing permissions.
  - The stalled import count leaves out imports an admin requested again or whose link was removed.
- Updated dependencies [6027aee]
- Updated dependencies [6027aee]
- Updated dependencies [5c3e303]
  - @colibri-social/community@2.21.18
  - @colibri-social/appview-db@0.29.6
  - @colibri-social/notifications@1.13.15
  - @colibri-social/projections@1.19.8

## 2.49.10

### Patch Changes

- 44784e5: Voice channels offer H.264 Constrained High (`640c28`) where they offered High (`640028`), so WebKit viewers can receive High profile video.
- Updated dependencies [44784e5]
  - @colibri-social/voice@0.6.3

## 2.49.9

### Patch Changes

- 01376c9: Bridges report which rooms they lack permissions in, and why a history import failed when the bridge can't see a room or read its earlier messages. The Discord bridge checks the View Channel and Read Message History permissions before importing, refreshes its room list when a role changes, and resumes the import once the permissions are fixed.
- 8cc63ef: Voice channels accept AV1 video, and the server tells each sharer which video layers viewers are watching so the sharer can stop sending the rest. The voice dashboard gains panels for video codecs, incoming video bitrate, viewer demand, viewer layers and producer score.
- 54ea518: Client preferences store a reduce motion choice (system, on or off). The GIF autoplay and loop limit settings cover every animated image, including custom emoji, avatars, banners and role badges.
- Updated dependencies [01376c9]
- Updated dependencies [8cc63ef]
- Updated dependencies [54ea518]
  - @colibri-social/lexicons@2.51.2
  - @colibri-social/appview-db@0.29.5
  - @colibri-social/community@2.21.17
  - @colibri-social/voice@0.6.2
  - @colibri-social/projections@1.19.7
  - @colibri-social/notifications@1.13.14

## 2.49.8

### Patch Changes

- 869498f: Emoji catalogs whose owner's host is unreachable retry the refresh after 15 minutes, and requests the client hangs up on no longer log as server errors.
- Updated dependencies [8a0dadf]
  - @colibri-social/community@2.21.16

## 2.49.7

### Patch Changes

- e5741bb: Moving an account's data to its own provider no longer stalls on channels from deleted Spaces. The AppView marks those channels as moved, drops the deleted Space, and the move finishes.
- 26ae16d: `social.colibri.beta.channel.create` now indexes the new channel before it responds, so opening the channel right away no longer fails with `ChannelNotFound` while space sync catches up.
- Updated dependencies [26ae16d]
  - @colibri-social/community@2.21.15

## 2.49.6

### Patch Changes

- ed7cf53: Bridged messages get their avatars back after the Space's host deleted the avatar file, stop replacing avatars for a registration once it's removed, park a member's host when it rejects the space credential with a bare `authentication required`.
- ec3876b: The AppView reports `colibri_pds_accounts`, the users active in the last 30 days by PDS software and operator domain, and the cluster dashboard shows both splits as pie charts.
- 0e4427a: `social.colibri.beta.bridge.replaceAvatar` now only reads the messages of the remote user whose avatar changed, and writes up to 50 of them per channel in one `applyWrites` call. Messages from the same Space no longer wait behind the rewrite.
- Updated dependencies [ed7cf53]
- Updated dependencies [0e4427a]
  - @colibri-social/lexicons@2.51.1
  - @colibri-social/community@2.21.14
  - @colibri-social/space-sync@0.10.12
  - @colibri-social/notifications@1.13.13
  - @colibri-social/projections@1.19.6

## 2.49.5

### Patch Changes

- 89a8ba9: Turning off "View channels" on a Space's default role now hides every channel from members who have no other way in. Spaces created or adopted since the last AppView restart gave every member read and post access regardless of the default role, and a restart re-granted the default permissions an admin had removed.
- bb1811b: A voice node that shuts down hands its calls to another voice node and sends callers there, so their calls keep running
- 3718a0c: Add `deploy/traefik/pds-edge.yml`, a Traefik route on the main node that serves `api.colibri.social` from the local AppView and falls back to the failover node, so a PDS on the same host that maps `api.colibri.social` to the node's public IP skips the Cloudflare round trip on every message send
- b4da8b1: A node that isn't main passes a client's write hint to the main node, then syncs the write itself 10 seconds later as a fallback. That sync publishes nothing once main has picked up the write.
- f81bd4a: Logs why a data move to a user's own server couldn't be verified, and how many records differed when the copies didn't match.
- bf4be6c: Checks that an account publishes an `#atproto_kem` key before it hosts a Space, and logs which space method a PDS is missing when it can't host one
- 2a3d212: Saving a new Space picture and banner at the same time keeps both images
- e152048: Spaces have a `handleChip` setting that picks which handle the Space header shows below its banner: the owner's handle (`owner`, the default), the Space host account's handle (`host`), or none (`none`). `community.update` sets it, and the community view returns it when it isn't `owner`
- 011bab4: A Space hosted on its owner's own account keeps running after the owner signs in to it again, so the AppView no longer asks for another sign-in a minute later
- 1ca6e26: Adds `doubleTapReactionCustomEmoji` to `social.colibri.beta.actor.defs#controls`, an AT URI for the custom emoji a double tap reacts with. The AppView stores it with the rest of a user's client preferences and returns it from `getPreferences`.
- d9566e6: A new Space now shows up right away on the creator's other signed-in devices. After creating a Space on Colibri, adopting an account with its password, or connecting a host through sign-in, the AppView sends the creator a `communityEvent` with `event: "create"` and the Space's view. The lexicon lists `create` as a known value of `communityEvent.event`.
- 73813ee: Adds an Administrator role permission. Members with it can do everything the Owner role can except delete the Space, transfer ownership or change its hosting, and channel permissions never hide a channel from them or stop them posting. They still can't change roles at or above their own.
  
  Adds an "Attach files" permission, granted to every Space's default role. A channel can turn it off for a role or member, and the AppView then drops messages carrying files, including forwarded ones, from anyone who lacks it there.
  
  Editing a role now also needs the role to sit below your own highest role, so moving a role from above you to below you is refused.
- 0008f3a: Client preferences can store whether joining a Space with more than 75 members sets its notifications to mentions and replies. The setting syncs across devices like the other client preferences.
- 831f4d7: Fix voice participants who stayed in a call after their connection closed while the join was still running, so a quick join and hang up no longer leaves them listed in the channel
- dc4504c: Removes unused dependencies and dead code
- c5b30eb: The AppView logs `bridge.import.rejected` with the error code, message and calling bridge whenever it rejects a `bridge.importMessages` or `bridge.reportBackfill` call, apart from rate limits, so failed history imports from self-hosted bridges show up in the AppView logs
- dd4f671: A Space that moves off the Colibri PDS asks its owner to sign in on the new server as soon as the move finishes
- 85dcb40: Owners of a Space hosted on their own PDS can give the AppView that server's rate limit bypass key (`PDS_RATE_LIMIT_BYPASS_KEY`). The AppView checks the key against the server before it stores it, then sends it only to that server and only on calls for that Space. Bridges, history imports and sync for the Space then skip the server's rate limits. History imports for these Spaces run at up to 25 messages per second with bursts of 1,000, configurable with `BRIDGE_IMPORT_RATE_WITH_KEY` and `BRIDGE_IMPORT_BURST_WITH_KEY`. When the server stops accepting the key, the AppView marks it as stopped working and stops sending it. Hosting details show the key's state without revealing the key.
- 592abd1: Only members of a Space can see who is in its voice channels. Profiles, member lists of other Spaces and presence updates no longer reveal someone's call.
- ca427b5: History imports that wait for another import in the same Space now show as queued, and finished imports no longer wait in line. Progress of imports that admins replaced or unlinked is cleared, so it no longer counts as stalled. Bridges import up to 5 messages per second per Space with bursts of 250, configurable with `BRIDGE_IMPORT_RATE` and `BRIDGE_IMPORT_BURST`.
- 266bda6: The community permission set includes `setHostRateLimitKey` and `deleteHostRateLimitKey`, and the AppView forwards both to the AppView that manages the Space.
- Updated dependencies [89a8ba9]
- Updated dependencies [2a3d212]
- Updated dependencies [e152048]
- Updated dependencies [1ca6e26]
- Updated dependencies [d9566e6]
- Updated dependencies [73813ee]
- Updated dependencies [0008f3a]
- Updated dependencies [4f0704c]
- Updated dependencies [dc4504c]
- Updated dependencies [dd4f671]
- Updated dependencies [36d5dd7]
- Updated dependencies [85dcb40]
- Updated dependencies [ca427b5]
- Updated dependencies [266bda6]
  - @colibri-social/community@2.21.13
  - @colibri-social/lexicons@2.51.0
  - @colibri-social/appview-db@0.29.4
  - @colibri-social/projections@1.19.5
  - @colibri-social/emoji@0.2.1
  - @colibri-social/blobs@0.5.6
  - @colibri-social/identity@0.6.2
  - @colibri-social/space@0.13.5
  - @colibri-social/voice@0.6.1
  - @colibri-social/notifications@1.13.12
  - @colibri-social/space-sync@0.10.11

## 2.49.4

### Patch Changes

- 6b76236: Messages no longer show up late after the main node changes. A node that isn't main now passes a client's write hint on to the main node, and a node giving up main hands its waiting writes to the next one. A node that becomes main syncs any writes still waiting from the last 15 minutes right away.
- 0bcc575: Drop links and open channels for deleted channels when a bridge registration is updated, so admins can save bridge settings after deleting a linked channel.
- fa6b50f: Have bridges report metrics to Grafana, with alerts on a new bridges dashboard.
- eae0f34: New accounts get notifications for mentions and replies only. People who already have a notification setting keep it.
- 4a238c8: Sub nodes no longer go deaf to live events after a network drop to the main node. The event bus connections use TCP keepalive and a 5 s query timeout, and the listener sends itself a probe every 15 s. A probe that fails or a listener that hears nothing for 45 s reconnects it. A publish that times out replaces the publisher connection. There are new metrics for this as well.
  
  The cluster dashboard gets 4 bus panels, and Grafana now also alerts on a stale listener, slow delivery, a backed-up queue and repeated reconnects.
- 88c47c8: Restarts no longer wait on clients that miss the drain notice. A draining node turns away new event sockets and closes the remaining ones a minute after the notice, so clients reconnect to another node. The log lists the origin and user agent of every socket that had to be closed.
- Updated dependencies [6b76236]
- Updated dependencies [0bcc575]
- Updated dependencies [eae0f34]
  - @colibri-social/space-sync@0.10.10
  - @colibri-social/community@2.21.12
  - @colibri-social/appview-db@0.29.3
  - @colibri-social/projections@1.19.4
  - @colibri-social/notifications@1.13.11

## 2.49.3

### Patch Changes

- 7f4ae67: A Space host that doesn't answer in time now gets a 504 `UpstreamTimeout` reply, which bridges retry. It used to get a 500. Bridged messages still post when the Space's host has lost the author's cached avatar, just without the avatar, and the bridge uploads the avatar again after a failed replacement. Removing a Space's picture or banner works when the host has lost the other image. Other writes that refer to a missing file answer 400 `BlobNotFound`. A failed profile cache write no longer fails `actor.getProfile`, and `community.listMigratable` reads legacy communities eight at a time.
- 9c882d9: Fixes signing in with your own account to host a Space failing on some servers with "The session was deleted by another process", and reports accounts whose PDS can't host Spaces as unsupported where it showed a generic failure.
- 24912ae: History imports back off when a Space host rate limits a community. The AppView answers a host's rate limit with a 429 and a `Retry-After` header, and stops calling that host for the community until the wait passes. Bridge rate limits carry `Retry-After` too. Imports are budgeted per community at 50 messages, refilling 0.4 a second, and bridge blob uploads at 20, refilling 0.5 a second.
  
  The bridge holds every write for a community until its `Retry-After` or `ratelimit-reset` passes. It retries rate-limited attachment and avatar uploads, so imported history keeps its files. Waits with a retry hint don't count toward a backfill's retries. A bridge runs one history import per community at a time, and three at most (`maxConcurrentBackfills`). The Discord connector logs `discord.rateLimited` when Discord holds a request.
- db4ddf9: Bridges and other accounts without a PDS no longer join the default Space when they call the AppView.
- 2b752e4: `notification.updateSeenForMessage` marks a ping seen even when its channel or thread has been deleted or the caller can no longer read it. It used to answer 400 `ChannelNotFound`, and clients kept retrying.
- 4d12185: The AppView sends far fewer requests to Space hosts. A Space with no write for 30 minutes (`SYNC_IDLE_AFTER_SECONDS`) stops renewing its notify registration and is swept once an hour (`SYNC_IDLE_SWEEP_SECONDS`). The first write after the registration lapses still reaches the AppView through the host's expiry notice, which re-registers the Space and catches up. Set `SYNC_IDLE_AFTER_SECONDS=0` to keep every registration renewed.
  
  `PDS_LOCAL_URL` sends calls for `PDS_URL` to a local address, so a node running next to its PDS skips the public network. When the local address can't be reached, calls go to `PDS_URL` for a minute before the AppView tries the local address again. The main node's compose file joins the AppView to the PDS's Docker network (`PDS_NETWORK`) and points `PDS_LOCAL_URL` at `http://pds:3000`.
  
  History imports write each request to the Space host in one commit, and fall back to one write per message when the host refuses the batch.
- Updated dependencies [9e0e919]
- Updated dependencies [7f4ae67]
- Updated dependencies [24912ae]
- Updated dependencies [4d12185]
  - @colibri-social/community@2.21.11
  - @colibri-social/lexicons@2.50.1
  - @colibri-social/space@0.13.4
  - @colibri-social/space-sync@0.10.9
  - @colibri-social/notifications@1.13.10
  - @colibri-social/projections@1.19.3
  - @colibri-social/blobs@0.5.5

## 2.49.2

### Patch Changes

- 3432ca7: A bridge added to a Space by its handle or DID now picks up that registration and relays messages. The AppView also resolves the handle of a bridge whose DID document has no PDS, so admin views and `com.atproto.identity.resolveDid` show it.

## 2.49.1

### Patch Changes

- ecec694: A large emoji pack no longer runs the main node out of memory. The AppView sends one catalog and library update per owner once a burst of emoji commits settles, at most 15 seconds after the first one.
- 0a78188: Invitations accept an optional `skipApproval` flag. Redeeming an invitation with the flag admits the user directly, even when the community requires approval to join. `createInvitation` needs the `approval.manage` permission to set it, and `invitationView` returns it.
- Updated dependencies [0a78188]
  - @colibri-social/lexicons@2.50.0
  - @colibri-social/appview-db@0.29.2
  - @colibri-social/community@2.21.10
  - @colibri-social/notifications@1.13.9
  - @colibri-social/projections@1.19.2

## 2.49.0

### Minor Changes

- 489f892: Add `autoplayGifs` to `social.colibri.beta.actor.defs#clientPreferences`, whether GIFs in chat play on their own

### Patch Changes

- d8f512b: Messages migrated from legacy communities no longer break `channel.listSummaries`. Community migration writes role and channel mentions as record keys, and message views reduce stored legacy role URIs to their key. When the default community doesn't exist, the AppView logs `defaultCommunity.missing` once and checks again every 10 minutes. A failed join for one user is retried after 5 minutes instead of on every request.
- b1d071c: Signing in to a Space host account started from the desktop or mobile app returns to the app when the sign-in ends.
- 8a75c8c: Emoji lookups for an account whose repo is gone, deactivated or taken down return an empty catalog.
- db287c1: Calls forwarded to another AppView no longer pass on the upstream `content-encoding` header. The forwarder receives the body already decoded, so browsers such as Firefox rejected these replies with `NS_ERROR_INVALID_CONTENT_ENCODING`.
- d8f512b: The main node no longer gets stuck in read-only after it takes the main role back while writes are held. It sends held writes to itself over loopback, and `colibri_process_memory_bytes` reports each node's resident memory and V8 heap.
- Updated dependencies [d8f512b]
- Updated dependencies [b1d071c]
- Updated dependencies [816acef]
- Updated dependencies [8a75c8c]
- Updated dependencies [489f892]
  - @colibri-social/community@2.21.9
  - @colibri-social/appview-db@0.29.1
  - @colibri-social/lexicons@2.49.0
  - @colibri-social/space@0.13.3
  - @colibri-social/notifications@1.13.8
  - @colibri-social/projections@1.19.1
  - @colibri-social/blobs@0.5.4
  - @colibri-social/space-sync@0.10.8

## 2.48.0

### Minor Changes

- c379be5: Channels can move out of a category, and the channels outside any category keep the order they're arranged in.
- f0b4a91: Users can choose to show only one listening activity at a time. When they pick teal.fm, Rocksky or atradio, others see that app's activity while it's live and the newest other one when it isn't

### Patch Changes

- 5537578: Channel summaries report a video as `attachmentKind: "video"` and a GIF as `attachmentKind: "gif"`, so clients can preview them as such.
- 6a702a8: New messages and unread markers reach clients faster. Write notifications and client hints now sync ahead of sweep work, and the sweep probes a member's empty channel repo at most once an hour.
- 1f14c06: Creating or reconnecting a Space on your own account works on PDSes that enforce space permissions. The sign-in asks for a new host permission set that covers the Space's own records, plus access to its emoji.
- 8468bc4: Members of a community that moves onto Spaces see the new Space in their sidebar right away, without restarting the app.
- 1685e1d: Presence updates sent right after someone joins or leaves a voice channel carry their current call.
- 2e3ea9d: Link previews and external media from slow hosts now load. The AppView waits up to 30 seconds for an external fetch, up from 10.
- 1513eb5: Categories are left out of the category list for members who can't see any of their channels.
- 3ebf0f6: The AppView joins every user to the Space set in `DEFAULT_COMMUNITY_DID` on their first signed-in request, whichever client they use and however they created their profile. A user who leaves that Space stays out.
- Updated dependencies [5537578]
- Updated dependencies [6a702a8]
- Updated dependencies [c379be5]
- Updated dependencies [1f14c06]
- Updated dependencies [f0b4a91]
- Updated dependencies [2e3ea9d]
- Updated dependencies [3ebf0f6]
  - @colibri-social/lexicons@2.48.0
  - @colibri-social/space-sync@0.10.7
  - @colibri-social/projections@1.19.0
  - @colibri-social/community@2.21.8
  - @colibri-social/space@0.13.2
  - @colibri-social/appview-db@0.29.0
  - @colibri-social/embeds@0.3.2
  - @colibri-social/notifications@1.13.7
  - @colibri-social/blobs@0.5.3

## 2.47.12

### Patch Changes

- 2bdff28: Fixes a node staying read-only after it takes the main role back from the failover node. A write that was waiting to reach the old main node now goes through on the node itself, and the node leaves read-only mode.
- 3bf54ee: Fixes the status page going stale while the node that hosts Uptime Kuma holds the main role. Deploying Uptime Kuma now opens its port to that node's own containers.
- Updated dependencies [55a81b7]
  - @colibri-social/community@2.21.7

## 2.47.11

### Patch Changes

- cf38194: Fixes requests for a Space whose PDS is gone failing with `UpstreamFailure`. When the Space's PDS answers with a 4xx error or can't be reached, the AppView treats the Space as having no other managing AppView, caches that for a minute, and serves the request itself.
- 96fab4c: Fixes the AppView crashing when Postgres closes an idle pooled connection, for example during a database restart or failover. The pool now drops the connection and logs `database.idleClientLost`.
- Updated dependencies [96fab4c]
  - @colibri-social/appview-db@0.28.2
  - @colibri-social/community@2.21.6
  - @colibri-social/notifications@1.13.6
  - @colibri-social/projections@1.18.6

## 2.47.10

### Patch Changes

- 1262f22: `colibri_polyfill_users` counts the accounts whose Space repos this AppView stores, labelled by `mode` (`polyfill` or `migrating`). Space members on a PDS without spaces support who have never written through Colibri are left out.
- 6a4e033: Refuses to create a Space on the account of the person creating it. A Space needs its own account or a brand account.
- d5918e7: Fixes signing in to a host account when creating a Space. The OAuth client metadata now uses the AppView URL as `client_uri`, so PDSes accept it.
- b2a3f60: `social.colibri.beta.channel.create` accepts a request without `category` and creates the channel uncategorized.
- Updated dependencies [6a4e033]
- Updated dependencies [b2a3f60]
  - @colibri-social/lexicons@2.47.1
  - @colibri-social/community@2.21.5
  - @colibri-social/notifications@1.13.5
  - @colibri-social/projections@1.18.5

## 2.47.9

### Patch Changes

- 41d4d53: A message whose channel mention stores a full space reference no longer breaks `listMessages` for the whole channel. The mention is reduced to its channel key, and a mention that can't be read is dropped. `emoji.getCatalog` treats a PDS that answers 404 for an emoji collection as having no emoji in it, and a client that drops a request mid-upload is no longer reported as an error.

## 2.47.8

### Patch Changes

- 68ecb96: `colibri-admin rollout now` takes over a rollout that's already running. The node being drained gets the new grace, counted from now, and so does every node after it. The order also clears a pause, so the rollout continues after the current node.

## 2.47.7

### Patch Changes

- 6b0ddca: Adds `embeds` to `social.colibri.beta.channel.defs#forwardView`. The AppView resolves link previews for the links in a forwarded message's copied body, and republishes the message once a slow preview loads, the same way it does for the message's own links.
- 925dc36: Tune Postgres on every node, and keep its settings current through rollouts.
  
  - `replica-entrypoint.sh` gives `shared_buffers` a quarter of the host's memory, capped at 8 GB, and `effective_cache_size` half of it. `SHARED_BUFFERS` and `EFFECTIVE_CACHE_SIZE` override both.
  - WAL is compressed with zstd, checkpoints run every 15 minutes (`CHECKPOINT_TIMEOUT`), and `max_wal_size` is 4 GB (`MAX_WAL_SIZE`). This cuts the WAL that replicas download and replay.
  - `pg_stat_statements` is preloaded. Run `CREATE EXTENSION IF NOT EXISTS pg_stat_statements` once on the primary to query it.
  - A rollout copies `replica-entrypoint.sh` from the new image to each node that runs Postgres. When the file changed, it recreates Postgres before it restarts the AppView. The main node skips the restart after it hands the main role to another node, because rejoining as a replica rebuilds its Postgres anyway.
- Updated dependencies [6b0ddca]
  - @colibri-social/lexicons@2.47.0
  - @colibri-social/community@2.21.4
  - @colibri-social/notifications@1.13.4
  - @colibri-social/projections@1.18.4

## 2.47.6

### Patch Changes

- f309abb: Fixes a new Space answering `CommunityNotFound` for about a second after `community.create` or `community.adopt` returns. Both now wait up to 5 seconds until the Space and its creator's membership are readable before they respond. Clients that loaded the Space's members right after creating it kept showing "Members didn't load" until a reload.
  
  Fixes the polyfill refusing `social.colibri.beta.actor.remoteSpace` records. Accounts whose data the AppView hosts can now record the Spaces they joined in their preferences space.
  
  Fixes a polyfill migration failing with `VerificationFailed` after the account's server started publishing its `#atproto_kem` key. `kemKeyFor` fetches the DID document again when the cached one has no KEM key.
  
  Fixes space credentials for an account that moved to another server. When the server from the cached DID document refuses `authorizeSpaceSync`, the AppView resolves the account's current server and asks that one. Until the cache expired, `grantSpaceAccess` failed with `UpstreamFailure` and a migrated account's data stayed hosted by the AppView.
- Updated dependencies [f309abb]
  - @colibri-social/identity@0.6.1
  - @colibri-social/space@0.13.1
  - @colibri-social/community@2.21.3
  - @colibri-social/blobs@0.5.2
  - @colibri-social/notifications@1.13.3
  - @colibri-social/projections@1.18.3
  - @colibri-social/space-sync@0.10.6

## 2.47.5

### Patch Changes

- db99a15: Fixes a main node hanging when Jetstream writes outpace its database. Jetstream now processes at most 8 events at a time and stops reading from the socket until one finishes. A paused socket no longer counts as idle.
  
  Postgres pools give up on a query after waiting 10 seconds for a connection. A query that waits longer fails with an error.
  
  While the main node's database watch reports the primary as down, `/cluster/ping` and writes forwarded from sub nodes answer 503 `DatabaseUnavailable`. Sub nodes queue those writes for up to `WRITE_QUEUE_SECONDS`.
  
  A rollout hands the main role to the failover node only when the failover node holds the Postgres primary. Otherwise it restarts the main node in place, and sub nodes queue writes during the restart.
- Updated dependencies [db99a15]
  - @colibri-social/appview-db@0.28.1
  - @colibri-social/community@2.21.2
  - @colibri-social/notifications@1.13.2
  - @colibri-social/projections@1.18.2

## 2.47.4

### Patch Changes

- cb9c3a6: Adds the `colibri_users` gauge, which counts accounts that have opened the client on this AppView. The `window` label splits it into all time, active in the last 24 hours, 7 days and 30 days, and online now. The cluster dashboard shows these counts in a new top row and a "Users over time" panel.

## 2.47.3

### Patch Changes

- 7df0bf2: Fixes messages that stayed missing on the sender's other devices until their next write. A client write hint that finds nothing new now pulls the repo again after 250 ms, 1 s and 3 s, unless a PDS notification already pulled the write. Chasing a notified revision waits between attempts on the same schedule.
- 7c6426b: Fixes the Jetstream consumer stalling on a connection that stays open but stops delivering events. It now pings the server every 15 seconds and reconnects from the last cursor after 60 seconds without a message or pong.
- Updated dependencies [7df0bf2]
  - @colibri-social/space-sync@0.10.5

## 2.47.2

### Patch Changes

- 652f240: Reactions on a message come back in the order each emoji was first added, and `getReactions` pages in that same order.
- 43b66c4: Post previews that cut text inside an emoji no longer break `listMessages` for the whole channel, and previews already stored that way load again.
- Updated dependencies [43b66c4]
  - @colibri-social/embeds@0.3.1

## 2.47.1

### Patch Changes

- 5e5d3b2: `federation.deliverNotification`, `federation.deliverRead` and `federation.retract` declare an empty JSON output, like every other method, and the AppView answers them with an empty object.
- 2f26be6: Sends the link embed to open channels when its preview resolves before the new message is announced, so fast links such as direct GIF URLs embed without a reload.
- Updated dependencies [5e5d3b2]
  - @colibri-social/lexicons@2.46.1
  - @colibri-social/community@2.21.1
  - @colibri-social/notifications@1.13.1
  - @colibri-social/projections@1.18.1

## 2.47.0

### Minor Changes

- caa3ad8: Accept requests another AppView forwards on a user's behalf. The forwarding AppView signs a service JWT as itself and names the user in the `colibri-acting-for` header. The request goes through only when the user's `social.colibri.beta.actor.appview` record lists that AppView, the AppView isn't blocked, and it stays under `FEDERATION_PEER_RATE` and `FEDERATION_PEER_BURST`. `FEDERATION_ENABLED=false` refuses all of them with `FederationDisabled` and drops `federation` from `describeServer`. `colibri-admin federation block|unblock|list` manages the blocklist
- e1d726f: Keeps notifications on other AppViews in step with the managing AppView:
  
  - When a message is deleted or hidden, the managing AppView sends `federation.retract` to the other AppViews of everyone it notified. The receiving AppView drops that notification, updates the user's badge on their sockets and clears the pushed banner. It only drops notifications the calling AppView delivered.
  - When a user's read covers notifications the managing AppView sent elsewhere, it sends `federation.deliverRead` and marks its own copies seen, so the next read doesn't send it again. The receiving AppView clears the matching pushed banners.
  - The managing AppView now keeps plain message notifications for users of other AppViews, even without a push device on it, so retractions and reads can find them. `NotificationDeps` has a new optional `usesOtherAppviews` check for this.
- 8e55a30: Delivers notifications to the other AppViews a user declared:
  
  - When a message notifies someone, the managing AppView queues a `federation.deliverNotification` call for each AppView in the recipient's `actor.appview` record other than itself. The call carries the rendered notification plus the Space and channel names for the push banner. `deliverNotification` has new optional `spaceName` and `channelName` inputs.
  - The main node sends queued deliveries right away and checks the queue every 15 seconds. A failed delivery is tried again after 30 seconds, 2, 10 and 30 minutes, then hourly. Deliveries still undelivered after 24 hours are dropped, as are deliveries the other AppView refuses for good. They live in the new `federation_deliveries` table, added by migration 0050.
  - The receiving AppView accepts a delivery when the caller manages the notification's Space and the recipient declared the receiving AppView. Blocked peers and the per-peer rate limit apply. It stores the notification with its view, sends it to the user's sockets, counts it toward the badge and pushes it. A repeated delivery for the same message is ignored.
  - `listNotifications` serves a delivered notification from its stored view.
- 5621e4c: Hosts a polyfilled user's repo for a Space on the AppView that manages that Space:
  
  - `polyfill.uploadBlob` and `polyfill.getBlob` take an optional `space` parameter. When another AppView manages that Space, the call goes there, so a blob sits next to the repo that references it. Without the parameter, both calls stay on this AppView.
  - `polyfill.beginMigration` also starts the migration on every AppView that manages one of the caller's remote Spaces and returns their spaces with its own. An AppView that refuses or doesn't answer is skipped, and calling `beginMigration` again picks it back up.
- e1d726f: Reports how much the polyfill hosts. Three new gauges, measured at most every 5 minutes:
  
  - `colibri_polyfill_users`: users with a known hosting mode, labelled by `mode` (`polyfill`, `migrating` or `native`).
  - `colibri_polyfill_blobs`: blobs stored for polyfilled users.
  - `colibri_polyfill_bytes`: storage polyfilled users take, labelled by `kind`. `blobs` is the size of their blobs in object storage, and `records` is the size of their records in the database.
  
  The Colibri Postgres dashboard shows them in four new panels: polyfilled users, polyfill blobs, total polyfill storage, and storage by kind over time.
- 6996adc: Forward requests about a community another AppView manages to that AppView, acting for the signed-in user, and relay its answer. A request that was already forwarded is never forwarded again: it gets `NotManagingApp` with the current managing AppView, and the forwarding AppView looks the community up again and retries once. With `FEDERATION_ENABLED=false` such requests get `FederationDisabled`. An AppView that doesn't answer gives `UpstreamFailure`
- fad7d26: Publish a `social.colibri.beta.community.host` record naming this AppView in every community it creates or adopts, and backfill it on startup for communities it already manages. Host OAuth sign-ins now also ask to write that record
- 01dc960: `actor.grantSpaceAccess` takes an optional `community`, which sends the grant to the AppView that manages that community. The new `remote_spaces` table holds the user's `actor.remoteSpace` records, and `actor.listCommunities` lists those communities next to local ones in the stored order. Communities whose AppView doesn't answer within 3 seconds come back in `unavailable`
- fb47131: `getCommunity` reports in `viewer.preferencesAccessUntil` until when this AppView can read the caller's preferences space. The field is missing when it holds no access, so a client on another AppView knows to grant access again. `SpaceCredentials` has a new `expiry(space)` method that returns the expiry of a held credential.
- a48d881: Resolve which AppView manages a community from its `community.host` record, with a 10 minute cache in `space_hosts` and a 1 minute cache for communities without one. `IdentityResolver.serviceEndpointFor` reads a service endpoint from a DID document. The federation tables are now part of the exported schema

### Patch Changes

- fb47131: `listCommunities` reuses the view of a Space on another AppView for 30 seconds per user, so repeated loads don't ask that AppView again each time
- d678c65: An invitation code only resolves for the community the invite link names, because codes are only unique within the AppView that issued them
- 858fcd1: Tighten federation between AppViews:
  
  - `deliverNotification`, `deliverRead` and `retract` answer `NotJoined` when the recipient has no `remote_spaces` row for the community, and `deliverNotification` refuses a channel or thread outside the notification's community. A failed host or declaration lookup answers `UpstreamFailure` with a 502.
  - A delivered notification is dropped when the recipient blocked its author or muted the author, community, channel or thread. Listing delivered notifications applies the recipient's blocks.
  - A `colibri-acting-for` request is only accepted on forwarded methods and `polyfill.beginMigration`. Other methods answer `ActingForNotAllowed`.
  - Forwards and deliveries refuse endpoints on private, loopback, link-local or unique-local addresses outside development and test. An oversized or interrupted answer counts as unreachable and the router answers 502.
  - With `FEDERATION_ENABLED=false`, the router decides from the local `communities` table alone. Personal spaces never trigger a host lookup.
  - Deliveries retry `NotDeclared` and `NotJoined`, and each queued row is claimed before it's sent, so two runners never send the same row. A failed declared AppViews lookup is cached as empty for a minute.
  - Checks against this AppView's DID accept every alias in `APPVIEW_DID_ALIASES`.
  - Migration 0051 removes duplicate notifications, keeping the earliest, and adds a unique index on `notifications (recipient, space, message_author, message_rkey)`. Inserts into `notifications` ignore conflicts.
- db8a366: Send the telemetry heartbeat only when `NODE_ENV` is `production`, so development AppViews stay out of the statistics
- 56371fd: Add per-group sound volumes and keep polyfilled blobs readable while the main node drains:
  
  - `social.colibri.beta.actor.clientPreferences` and `actor.defs#clientPreferences` have a `soundVolumes` object (`actor.defs#soundVolumes`) with a volume in percent for the `ping`, `presence`, `mic` and `video` sound groups. The AppView stores and returns it with the other client preferences.
  - Every node reads and writes SeaweedFS directly at `POLYFILL_S3_CLUSTER_ENDPOINT` and falls back to reading through the main node when SeaweedFS can't be reached. The SeaweedFS bucket, region, keys and path style setting are shared cluster config, so a failover node holding the main role serves blobs, accepts uploads and sweeps unreferenced blobs.
- 5137ec8: Forwards requests to the managing AppView with the same size limits this AppView applies to its own handlers. `polyfill.uploadBlob` bodies go up to 75 MB, other bodies up to 20 MB, and JSON bodies up to 1 MB. Forwarded answers from `polyfill.getBlob` go up to 75 MB and from `blob.get` up to 100 MB, and other answers up to 32 MB.
- Updated dependencies [5137ec8]
- Updated dependencies [caa3ad8]
- Updated dependencies [e1d726f]
- Updated dependencies [1a258d1]
- Updated dependencies [8e55a30]
- Updated dependencies [5621e4c]
- Updated dependencies [6996adc]
- Updated dependencies [fad7d26]
- Updated dependencies [858fcd1]
- Updated dependencies [01dc960]
- Updated dependencies [fb47131]
- Updated dependencies [56371fd]
- Updated dependencies [1c16c11]
- Updated dependencies [a48d881]
  - @colibri-social/lexicons@2.46.0
  - @colibri-social/appview-db@0.28.0
  - @colibri-social/notifications@1.13.0
  - @colibri-social/community@2.21.0
  - @colibri-social/projections@1.18.0
  - @colibri-social/space@0.13.0
  - @colibri-social/identity@0.6.0
  - @colibri-social/blobs@0.5.1
  - @colibri-social/space-sync@0.10.4

## 2.46.3

### Patch Changes

- dae5858: Stop the main-node jobs on a node that hands the main role back before they finish starting, and stop Space sync when a node gives up the main role. Park PDS hosts that keep rejecting Space sync or no longer resolve until they send a write notice again, and list or unpark them with `colibri-admin hosts parked` and `colibri-admin hosts unpark`.
- Updated dependencies [dae5858]
  - @colibri-social/appview-db@0.27.1
  - @colibri-social/space-sync@0.10.3
  - @colibri-social/community@2.20.5
  - @colibri-social/notifications@1.12.13
  - @colibri-social/projections@1.17.6

## 2.46.2

### Patch Changes

- 8acd0dc: Start Jetstream, the notification pruner and the other main-node jobs without waiting for the startup Space sync sweep to finish.

## 2.46.1

### Patch Changes

- 9c7454c: Store plain message notifications only for members with a push device, and prune them after 7 days. Editing a message no longer re-notifies the plain message audience.
- Updated dependencies [9c7454c]
  - @colibri-social/notifications@1.12.12

## 2.46.0

### Minor Changes

- 5cb9f7b: Add `colibri-admin network down` and `network up` to park and restart every node at once, and `colibri-admin db wipe` to empty the AppView data and the polyfill bucket while the network is down. The main node keeps the main role while parked and stops Jetstream and its background jobs.

### Patch Changes

- 06e34d7: Stop bridges from posting old Colibri messages again. Bridges match their stored messages and threads under both space URI formats, send nothing for an edit of a message they never sent, and skip new messages older than a day. The AppView no longer streams or notifies messages older than a day that a repo recovery picks up.
- Updated dependencies [5cb9f7b]
- Updated dependencies [06e34d7]
  - @colibri-social/appview-db@0.27.0
  - @colibri-social/blobs@0.5.0
  - @colibri-social/space-sync@0.10.2
  - @colibri-social/community@2.20.4
  - @colibri-social/notifications@1.12.11
  - @colibri-social/projections@1.17.5

## 2.45.4

### Patch Changes

- b8ea171: Migrate legacy communities in place so they keep their DID, and stop the migration with a retryable error when the AppView can't sign in as the community

## 2.45.3

### Patch Changes

- dbd18da: Move to the `0.0.0-spaces-alpha-20261124235736` atproto packages, which address spaces as `at:space/{did}/{type}/{skey}`, drop the `legacySpaceUris` feature and `LEGACY_SPACE_URIS`, rewrite stored `at://{did}/space/...` URIs to the new form, and keep indexing records that still embed the old form
- Updated dependencies [dbd18da]
  - @colibri-social/appview-db@0.26.1
  - @colibri-social/community@2.20.3
  - @colibri-social/lexicons@2.45.0
  - @colibri-social/notifications@1.12.10
  - @colibri-social/projections@1.17.4
  - @colibri-social/space@0.12.1
  - @colibri-social/space-sync@0.10.1
  - @colibri-social/blobs@0.4.3

## 2.45.2

### Patch Changes

- 1fe6291: Start Alloy on a new node when it joins the cluster
- c8bfd4b: Add the `legacySpaceUris` feature to `describeServer`, controlled by `LEGACY_SPACE_URIS` (on by default), which tells clients to send space URIs in the `at://{did}/space/...` form
- Updated dependencies [c8bfd4b]
  - @colibri-social/lexicons@2.44.0
  - @colibri-social/community@2.20.2
  - @colibri-social/notifications@1.12.9
  - @colibri-social/projections@1.17.3

## 2.45.1

### Patch Changes

- ff95f38: Serve community profile images to invited non-members, and add the bridged author's profile to channel summaries as `authorProfile`
- a3618ba: Log YouTube parser mismatches during artwork lookups at debug level
- Updated dependencies [ff95f38]
  - @colibri-social/lexicons@2.43.0
  - @colibri-social/community@2.20.1
  - @colibri-social/notifications@1.12.8
  - @colibri-social/projections@1.17.2

## 2.45.0

### Minor Changes

- e4bf3f5: Answer to more than one AppView DID
  
  `APPVIEW_DID_ALIASES` takes a comma-separated list of extra `did:web` DIDs. Service-auth tokens addressed to an alias, with any of the AppView's service fragments, pass the audience check. `/.well-known/did.json` returns the document for the requesting host: an alias host gets a document with the alias as its id and service endpoints on that host, and any other host gets the primary document.

## 2.44.0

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

- 1a985c7: Add `social.colibri.beta.sync.defs#bridgeUpdateEvent`. The AppView sends it to members with `community.manage` when a bridge reports remote rooms or history import progress.
- Updated dependencies [6cd05d3]
- Updated dependencies [1a985c7]
  - @colibri-social/lexicons@2.42.0
  - @colibri-social/community@2.20.0
  - @colibri-social/identity@0.5.0
  - @colibri-social/notifications@1.12.7
  - @colibri-social/projections@1.17.1

## 2.43.1

### Patch Changes

- 9e7d1d7: `IdentityResolver.resolveDid` and `resolveAtIdentifier` resolve a DID whose document publishes no handle, such as one with `alsoKnownAs: ["at://"]`, and return `handle: null`. The document still needs a signing key and an `#atproto_pds` service. `social.colibri.beta.bridge.install` accepts such a bridge DID and names the registration after the DID.
- Updated dependencies [9e7d1d7]
- Updated dependencies [9e7d1d7]
  - @colibri-social/identity@0.4.1
  - @colibri-social/notifications@1.12.6
  - @colibri-social/community@2.19.1

## 2.43.0

### Minor Changes

- 0d28440: Bridges that set up rooms with commands, such as Lightning, can connect to a community without a pairing code. `social.colibri.beta.bridge.install` takes a community and the bridge's handle or DID and writes a registration with platform `external`, the community DID as its remote space, and no linked or open channels. It answers `BridgeNotFound` when the handle or DID doesn't resolve and `AlreadyRegistered` when the bridge is already installed.
  
  Registrations gain an optional `channels` list of open channels, set through `bridge.update`. A bridge may read, subscribe to and post in an open channel and in its unrestricted threads without a room on the other service. `links` keep working as before.
  
  `social.colibri.beta.bridge.listChannels` lists a community's text channels that every member can read to the bridge holding the registration, with `viewer.canRead` and `viewer.canPost` set for the channels open to it. `permissionBridge` includes it, and `permissionCommunity` includes `bridge.install`. In `@colibri-social/bridge-core`, `ColibriClient.listChannels` calls it and `BridgeContext` gains `channels(community, registration)`.
  
  A bridge-core connector that implements `receiveChannelMessage` hears every new message in the open channels of its enabled registrations, as `OpenChannelMessage` with the author and the text as markdown. It skips edits, imported history and the bridge's own posts. `BridgeContext.reply()` posts in an open channel under a remote author's name, optionally as a reply to a message, and returns the new record key.
- 7c3c39c: Posting in a voice channel's chat needs `message.send` and `voice.chat`, so a channel override that denies `message.send` makes the chat read-only while members keep reacting. `voice.chat` controls reading the chat, and joining the call still needs `voice.connect`. A voice channel's legacy posting allow list restricts joining, chat posting and reactions. The new `canConnect` check replaces `canPost` for joining a call.

### Patch Changes

- Updated dependencies [0d28440]
- Updated dependencies [7c3c39c]
  - @colibri-social/lexicons@2.41.0
  - @colibri-social/community@2.19.0
  - @colibri-social/appview-db@0.26.0
  - @colibri-social/projections@1.17.0
  - @colibri-social/notifications@1.12.5

## 2.42.0

### Minor Changes

- 6cf84e8: Add the `message.react` channel permission. It controls adding and removing reactions apart from `message.send`, so members can react in channels where they can't post. Every member holds it by default, existing Spaces get it on their default role, and channel and category overrides can allow or deny it. Reacting in a voice channel's chat also needs `voice.chat`. A channel's legacy posting allow list applies to reactions too. Projection admission checks each collection in a change on its own.
  
  Unfurl Klipy GIF page links through the Klipy items API. `embed.defs#gifView` gains optional `videoUrl` and `mimeType` fields for GIFs served as video, and saved GIF favorites keep both fields.

### Patch Changes

- Updated dependencies [6cf84e8]
  - @colibri-social/lexicons@2.40.0
  - @colibri-social/community@2.18.0
  - @colibri-social/embeds@0.3.0
  - @colibri-social/appview-db@0.25.2
  - @colibri-social/projections@1.16.4
  - @colibri-social/notifications@1.12.4

## 2.41.11

### Patch Changes

- 38bbf47: Create the profile space of new and migrated Spaces as a managed space that only members can read. Non-members still get the name, description and images from the AppView. The AppView no longer switches existing profile spaces to public reads on startup. The workspace uses pnpm 12.21.0
- Updated dependencies [38bbf47]
  - @colibri-social/community@2.17.5
  - @colibri-social/lexicons@2.39.2
  - @colibri-social/notifications@1.12.3
  - @colibri-social/projections@1.16.3

## 2.41.10

### Patch Changes

- c1f957d: Fixes a server error when a bridge reports its room list twice at the same time
- Updated dependencies [c1f957d]
  - @colibri-social/community@2.17.4

## 2.41.9

### Patch Changes

- bb5fbb6: List every collection of the preferences space and the voice channel space in their lexicons, drop `voiceSelfState` from the client frames in the events socket description, remove the unused `MESSAGE_RETENTION_DAYS` and `ADMIN_PASSWORD` settings, require Node 24.22.3, and move the README's guides to the documentation site.
- Updated dependencies [bb5fbb6]
  - @colibri-social/lexicons@2.39.1
  - @colibri-social/community@2.17.3
  - @colibri-social/notifications@1.12.2
  - @colibri-social/projections@1.16.2

## 2.41.8

### Patch Changes

- 33853e8: Log a `polyfill.uploadRejected` warning when `social.colibri.beta.polyfill.uploadBlob` answers with an error status. The warning records the response body, the request's content headers, the node that handled it, and the node that forwarded it
- c35ee92: Hand the main role back from the failover node to a main node on the same or a newer version, and check for an update when a node takes the main role, so a release with migrations reaches every node
- Updated dependencies [c35ee92]
  - @colibri-social/appview-db@0.25.1
  - @colibri-social/community@2.17.2
  - @colibri-social/notifications@1.12.1
  - @colibri-social/projections@1.16.1

## 2.41.7

### Patch Changes

- d45150f: Remove notifications whose message was deleted, so they no longer show a deleted message banner

## 2.41.6

### Patch Changes

- e324217: Forward polyfill blob uploads of up to 75 MB from replica nodes to the main node. Other forwarded writes keep the 21 MB limit and are turned away before their body is read. Forwarded requests get one extra second per MiB of body before they time out, and a replica holds at most 128 MiB of writes while the main node is away.
- 1154ca5: Keep blobs over 16 MB on disk after the first request, so video seeks and repeat plays no longer fetch them from the author's server again. Concurrent requests for the same blob share one download. `BLOB_DISK_ORIGINAL_MAX_BYTES` sets the budget (4 GiB by default, 0 turns it off). QuickTime movies are now served as `video/quicktime` so they play inline.
- bd08d53: Read synced records back from the Postgres primary when publishing live events. A new message now reaches other clients, and its notification keeps the attachments, while the main node runs on a host with a lagging read replica
- Updated dependencies [1154ca5]
  - @colibri-social/blobs@0.4.2

## 2.41.5

### Patch Changes

- 5c167dc: Remove a message's notifications when it is deleted, stop counting pings for deleted messages, and let clients mark a deleted message's ping as seen
- Updated dependencies [5c167dc]
  - @colibri-social/notifications@1.12.0

## 2.41.4

### Patch Changes

- d49a097: Send the drain notice to sockets that connect while the node is draining
- b06b82a: Log the wait for a main node once instead of every 30 seconds on the node that holds the main role

## 2.41.3

### Patch Changes

- b261ecb: Send smaller animated webp previews for GIF picker tiles
- ded8dc5: Read polyfilled blobs through the main node on every other node, so only the main node holds the SeaweedFS credentials

## 2.41.2

### Patch Changes

- cc530b6: Serve timeline previews, polyfill-hosted blobs and invite page images correctly
- Updated dependencies [cc530b6]
  - @colibri-social/blobs@0.4.1

## 2.41.1

### Patch Changes

- 1e1ed11: `social.colibri.beta.community.listMigratable` leaves out legacy communities stored in their owner's repo. `legacyCandidates` no longer lists the actor's own repo for them.
- cd35eb6: Rollouts update the main node first when a release brings database migrations, so other nodes no longer start against an old schema. Nodes without the main role wait at startup until the main node has applied every migration they know.
- 672fcb0: `colibri-admin node shutdown` on the main node moves the Postgres primary and the main role to the failover node first, then drains the old main. The switchover picks a node with the failover role when no other main node is free.
- Updated dependencies [1e1ed11]
  - @colibri-social/community@2.17.1

## 2.41.0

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
- 61e8260: The compose files can run a SeaweedFS bucket server for attachments of people whose server can't host spaces yet. Turn it on with `COMPOSE_PROFILES=blobs` on the main node, and set `POLYFILL_S3_BUCKET`, `POLYFILL_S3_ACCESS_KEY_ID` and `POLYFILL_S3_SECRET_ACCESS_KEY`. The AppView creates the bucket on the first upload. Sub nodes get the same settings when they're provisioned, and reach the main node's bucket over the tailnet on port 8333.
- 61e8260: Stores attachments for accounts whose repos the AppView hosts in an S3-compatible bucket.
  
  - `social.colibri.beta.polyfill.uploadBlob` stores up to 75 MB under the raw sha256 CID and returns a blob ref. Without a bucket it fails with `BlobStorageUnavailable`.
  - `social.colibri.beta.polyfill.getBlob` returns a blob to the account that stored it.
  - `social.colibri.beta.blob.get` serves stored blobs to other members from the bucket, with the same CID check, previews and ranges.
  - Blobs no record references within 24 hours are deleted.
  
  Set `POLYFILL_S3_BUCKET`, `POLYFILL_S3_ACCESS_KEY_ID` and `POLYFILL_S3_SECRET_ACCESS_KEY` to turn storage on. `POLYFILL_S3_ENDPOINT`, `POLYFILL_S3_REGION` and `POLYFILL_S3_FORCE_PATH_STYLE` point it at a host other than AWS.
  
  `@colibri-social/blobs` adds `S3BlobBucket`, `MemoryBlobBucket`, `blobBucketKey` and a `polyfill` option on `BlobService` that serves blobs from such a bucket before asking the author's host.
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

### Patch Changes

- Updated dependencies [919ce39]
- Updated dependencies [e7543ed]
- Updated dependencies [61e8260]
- Updated dependencies [61e8260]
- Updated dependencies [61e8260]
- Updated dependencies [6c5818a]
  - @colibri-social/appview-db@0.25.0
  - @colibri-social/lexicons@2.39.0
  - @colibri-social/community@2.17.0
  - @colibri-social/projections@1.16.0
  - @colibri-social/blobs@0.4.0
  - @colibri-social/space-sync@0.10.0
  - @colibri-social/notifications@1.11.1

## 2.40.0

### Minor Changes

- a43636b: Prunes notifications every hour on the main node, deleting seen notifications after 30 days and every notification after 90 days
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

- a43636b: Sub-nodes keep their control link to the main node healthy on their own. A node that hands off the main role closes every control link, so sub-nodes dial the new main node. A sub-node now retries after the main node refuses its link, drops a link that hears no ping for 30 seconds, gives up on a handshake after 10 seconds, and moves its link when the registry names a different main node. Rollouts that wait for a missing link log the node's link history and heartbeat, and a forced rollout that gives up names the missing link as the cause.
- bc5e956: Skips schema migrations at startup while the database is read-only, so a main node whose Postgres is fenced or rebuilding as a replica starts instead of crashing. A node runs the migrations when it takes the main role. `@colibri-social/appview-db` exports `acceptsWrites`
- a43636b: Labels push delivery metrics by payload type and exports every series at zero from startup
- Updated dependencies [bc5e956]
- Updated dependencies [c9104d3]
- Updated dependencies [a43636b]
- Updated dependencies [3b3b2b7]
- Updated dependencies [4bcbcf0]
- Updated dependencies [4bcbcf0]
  - @colibri-social/appview-db@0.24.0
  - @colibri-social/lexicons@2.38.0
  - @colibri-social/notifications@1.11.0
  - @colibri-social/community@2.16.0
  - @colibri-social/identity@0.4.0
  - @colibri-social/space@0.12.0
  - @colibri-social/space-sync@0.9.0
  - @colibri-social/voice@0.6.0
  - @colibri-social/projections@1.15.4
  - @colibri-social/blobs@0.3.1

## 2.39.0

### Minor Changes

- 6b23a08: Clustered nodes name themselves on every response with the `colibri-node` and `colibri-node-region` headers, exposed to browser clients through CORS

## 2.38.0

### Minor Changes

- 477dee5: Add `colibri-admin db backup [full|diff|incr]`. The main node runs a pgBackRest backup of its own Postgres through Ansible, waits for it and prints the result, or the last lines of the output when it fails. The backup is a full one unless you choose another type. It refuses when Postgres on the main node isn't the primary, appends its output to `/var/log/colibri-backup.log` and refreshes the backup age metric afterwards.
- 477dee5: Collect logs and table stats in Grafana. `monitoring deploy` now also starts Loki (`LOKI_IMAGE`, default `grafana/loki:3.7.9`) next to Prometheus, and Alloy on every node sends the logs of each Docker container there, labeled with `node`, `service` and `project`. Loki keeps 30 days. A new "Colibri logs" dashboard shows log volume, warnings and errors per node, and the log lines, filtered by node, service and a search term. The Postgres dashboard gains the message count, messages added in the last 24 hours, a table of every table with its rows, size, index size, dead rows, inserts and sequential scans, and charts for table sizes, writes and dead rows per table. The cluster dashboard layout follows the latest export.

### Patch Changes

- 477dee5: Show pgBackRest errors from `stanza-create` in `backup.sh`. The output went to `/dev/null`, so a failing backup stopped without a message and left `/var/log/colibri-backup.log` empty.
- 477dee5: Default `BACKUP_REPO_PATH` to `/home/colibri`. A Hetzner Storage Box keeps your files under `/home`, and with `/colibri` pgBackRest couldn't create the repository and crashed during `stanza-create`.

## 2.37.2

### Patch Changes

- db4be72: Rearrange the Grafana cluster dashboard: the six overview tiles take two rows of wider panels, and the charts below move down to match.
- bbe2d7b: Fix `colibri_jetstream_lag_seconds`, which read Jetstream v2's sequence cursor as a timestamp and reported about 57 years. It now measures the time since the last event by the event's own `time`, or by when it arrived. Each node also reports `colibri_build_info` labelled with its AppView version, and the cluster dashboard shows a Versions table per node.
- f827675: Redeploy monitoring when it changes. Each time the main node takes the main role, it compares a hash of `deploy/observability`, the monitoring templates and playbooks, the Grafana password, `ALERT_WEBHOOK_URL` and the monitoring images with the last deploy, and runs `monitoring deploy` again for the Prometheus node when they differ. New dashboards, alert rules and webhook URLs reach Grafana after a release without running the command by hand.

## 2.37.1

### Patch Changes

- bd5b9ff: Use mediasoup's kernel6 prebuilt worker in the image. On build hosts with a 7.x kernel, mediasoup picked the kernel7 worker, which needs a newer glibc than the image has, and compiled the worker from source on every uncached build. The Dockerfile now downloads the worker for `MEDIASOUP_VERSION` and points `MEDIASOUP_WORKER_BIN` at it, and fails the build when the installed mediasoup version differs.
- 7447c85: Show where each node runs on the status page. Nodes have an optional location, set with `colibri-admin node add --location "Helsinki, Finland"` or `colibri-admin node location <id> [<text>]`, and listed by `node list`. Status page monitors use it as their name and fall back to the node ID. A changed location renames the monitor in place, so its uptime history stays. Region groups are titled by area (Europe, North America, South America, Asia, Oceania, Middle East, Africa) in that order, after the API. Adds a `location` column to `nodes` and `node_join_tokens`.
- f1f8ff4: `node add --ip` now says that the node shows up in `node list` only after bootstrap finishes, and points at the AppView logs to follow it.
- 7447c85: Add `colibri-admin rollout now [--grace 2m]`. It resumes paused rollouts and updates every node to the `stable` image at once, one at a time under the quorum rule. Each node drains for the given grace in place of `DRAIN_GRACE_MINUTES`, so clients and calls move to other nodes before it restarts, and the main node stops itself after the same grace. A node that quorum holds back is retried every 10 seconds for up to 10 minutes.
- 7447c85: Redesign the status page. `deploy/uptime-kuma/status.css` gives it Colibri's type, colors and layout in light and dark, with readable incident and maintenance cards in every style. The main node now sets the page title to "Colibri status", adds a description and footer links, uploads the Colibri logo when the page still has Kuma's, refreshes the page every 60 seconds and hides tags and certificate expiry.
- 206525d: Give `PUBLIC_HOST` and `API_HOST` their own Traefik routers, so each name gets its own certificate. With one router, a failed challenge for the API host behind the Cloudflare load balancer also left the node's own name without a certificate.
- Updated dependencies [7447c85]
  - @colibri-social/appview-db@0.23.1
  - @colibri-social/community@2.15.3
  - @colibri-social/notifications@1.10.1
  - @colibri-social/projections@1.15.3

## 2.37.0

### Minor Changes

- 0a73387: Add `colibri-admin` and share settings across AppView nodes.
  
  - `colibri-admin` ships in the AppView image. Run it inside the main node's container: `node list`, `node add <id> --region --roles [--public-url]`, `node shutdown <id> --maintenance|--retire [--grace 15m] [--force]`, `node resume <id>`, `node remove <id> [--force]`, `rollout pause|resume`, and `config list|set|unset|import`. It exits with 1 when the main node refuses and 2 on a usage error.
  - Shutdown and resume orders travel over the event bus to the main node, which answers within 30 seconds. They need the Postgres setup.
  - Shared settings live in `cluster_config`, encrypted with `CREDENTIAL_ENCRYPTION_KEY`. Settings that describe a single node, such as `NODE_ID`, `ROLES`, `DATABASE_READ_URL` or `SFU_ANNOUNCED_IP`, stay local and are refused. `config import` reads an env file and stores only the shared settings.
  - A node with `MAIN_NODE_URL` fetches the shared settings from the main node before it loads its configuration, along with its ID, region and roles from the registry. Its own environment wins. When `MAIN_NODE_URL` points at a node that is no longer main, it follows that node to the current one. It retries for two minutes, then exits.
  - The node secret file now holds the node ID next to the secret.
  - `@colibri-social/appview/cluster` exports the registry, config store, orders and event bus for the CLI.
- 19f118e: Back up Postgres with pgBackRest.
  
  - The main and failover nodes run `ghcr.io/colibri-social/postgres:18` (`POSTGRES_IMAGE`), the official Postgres 18 image with pgBackRest, published by the image workflow.
  - With `BACKUP_REPO_HOST`, `BACKUP_REPO_USER` and `BACKUP_CIPHER_PASS` set, the primary archives its WAL to that SFTP repository (`BACKUP_REPO_PORT`, default 23, and `BACKUP_REPO_PATH`, default `/colibri`) at most `ARCHIVE_TIMEOUT` seconds (default 300) behind. Backups are encrypted with AES-256, compressed with zstd, and the last 4 full backups are kept.
  - `deploy/postgres/backup.sh` runs only where Postgres is the primary, creates the stanza on first use, and takes a full backup on Sundays and an incremental one on other days. `node add` copies the key from `BACKUP_SSH_KEY_FILE` and the settings to the failover node and schedules its backups and the backup age check.
  - `pgbackrest-age.sh` takes `PGBACKREST_CMD` to run pgBackRest inside the Postgres container.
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
- 6605f3d: Serve image attachments as smaller previews and keep rendered previews on disk.
  
  - Image attachments get a `previewUrl` with the new `timeline` variant: at most 1280 px on the long edge, WebP for still images, and animated WebP or GIF for animated ones. It's signed for the viewer like `url` and served after the same authorization check. Other files get no preview.
  - Rendered variants are kept on disk in `BLOB_DISK_CACHE_DIR` (default `./data/blob-cache`, `/data/blob-cache` in the compose stacks) up to `BLOB_DISK_CACHE_MAX_BYTES` (default 10 GB, `0` turns it off), with the least recently used ones removed first. They survive restarts. The in-memory cache stays in front, and originals still stream from the PDS.
  - Concurrent requests for the same variant share one render, and at most `BLOB_RENDER_CONCURRENCY` renders run at once (default half the CPU cores).
  - `@colibri-social/blobs` adds `DiskVariantCache`, the `timeline` variant, and the `disk` and `renderConcurrency` options on `BlobService`.
  - The main node in `docker-compose.scaled.yml` keeps its node secret in the data volume.
- cd8f0e9: Hand the main role to the failover node during updates and outages.
  
  - Nodes with the `main` role always try for the main lock on the Postgres primary. Nodes with the `failover` role stay back while a `main` node answers the new `GET /cluster/alive` on `CLUSTER_PORT` and isn't draining. They take the lock when no `main` node answers or all of them drain, when the main node hands the role over with the new `takeMain` control frame, or when a live `main` node hasn't claimed the role for 30 seconds.
  - A failover node holding the main role hands it back once a node with the `main` role has been active on the same version for 2 minutes.
  - The rollout no longer restarts the main node in place when a failover node already runs the new version. The main node pulls the image, hands the main role to that node, waits up to 60 seconds for it to take over, then restarts. Sub nodes hold writes for the seconds of the handover. If nobody takes over, the main node keeps the role and the rollout pauses.
  - A node with the `main` role issues its own node secret on its first start, so it forwards writes and keeps a control link like any other node while another node is main. A node only forwards writes while it isn't main.
  - Main and failover nodes run Ansible, Cloudflare and Uptime Kuma syncs only while they hold the main role, and only when `SSH_KEY_FILE` exists for Ansible.
  - A draining node stops trying for the main lock.
- da22296: The main node reads the shared settings too. A clustered node without `MAIN_NODE_URL` reads `cluster_config` from its own database at boot with `CREDENTIAL_ENCRYPTION_KEY`, so settings stored with `colibri-admin config set` reach it without being copied into its `.env`. Its own environment still wins, and it starts with only its own settings when the store can't be read.
- e917950: Deploy Prometheus, Grafana and Grafana Alloy across the cluster.
  
  - `colibri-admin monitoring deploy <node>` runs the new `monitoring` playbook. It starts Prometheus (`PROMETHEUS_IMAGE`, default `prom/prometheus:v3.15.1`, 90 days of data, remote write enabled) and Grafana (`GRAFANA_IMAGE`, default `grafana/grafana:13.2.5`, password from `GRAFANA_ADMIN_PASSWORD`) on the node's tailnet address. It then stores `PROMETHEUS_REMOTE_WRITE_URL` and runs the new `alloy` playbook on every node. Provisioning a node runs `alloy` too once monitoring exists.
  - Alloy (`ALLOY_IMAGE`, default `grafana/alloy:v1.21.2`) runs in the `monitoring` compose profile. It sends host metrics, the AppView's metrics, Postgres metrics where a database runs, and on the main node probes of the PDS, labeled with the node and region. It also reads `.prom` files from `/var/lib/colibri/metrics`, where `deploy/observability/pgbackrest-age.sh` writes the last backup time.
  - Grafana gets four dashboards (cluster, hosts, voice, Postgres). The hosts dashboard shows ingress and egress on public interfaces per node: totals for the selected range and the last 30 days, and daily bars. The cluster dashboard shows total ingress and egress. Alerts fire for a missing node, replication lag over 30 seconds, a backup older than 26 hours, a disk over 85% full, XRPC 5xx over 2% and read-only mode. With `ALERT_WEBHOOK_URL`, alerts go to that webhook.
  - The AppView listens for metrics on `0.0.0.0` inside the node and main compose stacks. Node `.env` files carry `NODE_REGION`, and the database URLs in them escape the user and password.
- ac153a2: Report metrics, traces and logs, and send an anonymous daily heartbeat.
  
  - The AppView serves Prometheus metrics on `METRICS_HOST:METRICS_PORT` (default `127.0.0.1:9464`, `0` turns them off), labeled with the node and region: XRPC duration by method and status, client sockets, Jetstream lag and events, the space sync queue, lag and failures, push deliveries by provider and outcome, drain state, write mode and queued writes, calls and participants, SFU worker CPU, bitrate, packet loss and transports by ICE state, and TURN credential requests.
  - Sentry traces every request except `/health` and keeps those over 1 second, those that failed, and `SENTRY_TRACES_SAMPLE_RATE` (default 0.1) of the rest. Voice joins, transport setup, space repo syncs and push sends get their own spans. Logs at info and above go to Sentry Logs. Clustered nodes tag events with their ID, region and roles.
  - The main node sends an anonymous heartbeat once a day to `COLIBRI_TELEMETRY_URL` (default `https://telemetry.colibri.social/v1/heartbeat`), an hour after the first start logs a notice. Counts are rounded into ranges. `COLIBRI_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1` turns it off.
  - `@colibri-social/telemetry` builds, buckets and sends the heartbeat.
  - `VoiceSfu.stats()` reports calls, participants, transport stats and worker CPU. `WorkerPool.usage()` reads worker CPU time.
  - `SpaceSyncEngine.queueStats` reports pending and running repo syncs.
- 2d63cc4: Provision cluster nodes with Ansible and publish the AppView image.
  
  - Every push to `main` publishes `ghcr.io/colibri-social/api:edge` and `sha-<commit>`. A push that changes the `@colibri-social/appview` version also publishes the version tag and `stable`.
  - The image carries `ansible-core`, `openssh-client`, the playbooks in `deploy/ansible` and `colibri-admin` on the `PATH`.
  - `colibri-admin node add <id> --region --roles --public-url --ip [--workers]` has the main node bootstrap the server over SSH: Docker, Tailscale, a firewall, Caddy with Let's Encrypt, the AppView and, for sub and failover nodes, a streaming Postgres replica. The node joins with a one-time token. Without `--ip`, `node add` prints the settings for a manual setup.
  - `colibri-admin node recover <id>` restarts a node's stack. `node remove <id>` runs the remove playbook over the tailnet, then forgets the node.
  - The main node needs `TAILSCALE_AUTH_KEY`, `POSTGRES_REPLICATION_PASSWORD` and an SSH key at `SSH_KEY_FILE` to provision. `NODE_IMAGE`, `SSH_USER`, `ANSIBLE_DIR`, `REGISTRY_USER` and `REGISTRY_TOKEN` are optional. Ansible runs one playbook at a time and logs every line.
  - `docker-compose.scaled.yml` runs a main node: the Postgres primary with replication, the AppView with the main role and Caddy. Its `local-cluster` profile adds a replica, a sub node and a voice node for testing on one machine.
  - `docker-compose.yml` pulls `ghcr.io/colibri-social/api:stable` and gains an opt-in `updater` profile that keeps a single AppView on the newest stable image.
  - `colibri-admin config import -` reads the env file from standard input.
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
- 35b87d0: Roll out new images across the cluster and keep Cloudflare in step with the registry.
  
  - The main node checks `NODE_IMAGE` every `UPDATE_POLL_MINUTES` (default 15, `0` turns it off) and reads the version from the image's `org.opencontainers.image.version` label. Nodes on an older version update one at a time: sub nodes, then the failover node, then the main node. Each pulls the image pinned by digest, drains while the quorum floor holds, restarts and must report the new version within 10 minutes. A failed step pauses rollouts. The main node restarts itself in place from `STACK_DIR` (default `/opt/colibri`).
  - Drain orders take a new `update` mode. A node drained for an update answers 503 until it restarts, and restarts on its current image after 15 minutes without one.
  - With `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ZONE_ID`, provisioning a node creates a DNS-only A record for its public host and removing it deletes the record. Records the main node didn't create are left alone.
  - With `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_LB_ID`, the main node keeps one pool per region of `api` nodes, a `/health` monitor and geo steering on that load balancer every minute. `CLOUDFLARE_GEO_REGIONS` maps regions to Cloudflare region codes.
  - The `update` playbook takes `pull_only` and `stack_dir`.
- 6246850: Post incidents and schedule maintenance on the status page from `colibri-admin`.
  
  - `colibri-admin status` opens a menu built on `@clack/prompts` to browse nodes, open incidents, post updates, resolve them, and schedule or end maintenance.
  - `status incident list [--all]`, `create <title> [--message] [--style]`, `update <id> <message> [--title] [--style]` and `resolve <id> [<message>]` work on the `KUMA_STATUS_SLUG` page. Each update goes on top of the incident's text with its UTC time.
  - `status maintenance list`, `schedule <title> --start --end [--nodes] [--message]` and `end <id>` manage one-off maintenance windows. They show on the status page and mark the named nodes' monitors. Times take `now`, `+30m`, `+2h`, `+1d` or an ISO date.
  - The Uptime Kuma client in `@colibri-social/appview/cluster` reads, posts, edits and resolves incidents and adds, lists and ends maintenance.
- 418b56f: Run the status page on Uptime Kuma and keep its monitors in step with the cluster.
  
  - `colibri-admin status deploy <node>` runs the new `uptime-kuma` playbook on a node. It starts Uptime Kuma (`KUMA_IMAGE`, default `louislam/uptime-kuma:2.5.7-slim`) on the node's tailnet address and serves `KUMA_PUBLIC_URL` through the node's Caddy, with the dashboard, settings and socket paths answering 404. With Cloudflare set up, the status host gets a CNAME to the node.
  - With `KUMA_URL`, `KUMA_USERNAME` and `KUMA_PASSWORD`, the main node keeps an HTTP monitor on `/health` for the API host and every node that isn't retired. Nodes in maintenance or draining are paused, monitors of retired nodes are deleted, and other monitors are left alone. On a fresh Kuma it creates the account first.
  - The `KUMA_STATUS_SLUG` status page (default `colibri`) lists the API, then one group per region, styled with `deploy/uptime-kuma/status.css`.
  - Caddy on every node, and on the main node in `docker-compose.scaled.yml`, imports extra sites from `caddy-sites/`. The scaled stack's Caddy reads `deploy/caddy/Caddyfile`.
- 19f118e: Move the primary on purpose with `colibri-admin db switchover <node>`.
  
  - `db switchover <node>` moves the Postgres primary and the main role to a node with the `main` or `failover` role, for example before maintenance on the main node's host. It uses the same steps as `db failback`, which now refuses a target without either role.
  - A failover node keeps the main role while its own Postgres is the primary, so it no longer hands the role back to a `main` node that would write across the tailnet.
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
- 885c51d: Send writes from sub nodes to the main node.
  
  - A node with the `api` role that doesn't hold the main role forwards every XRPC procedure to the main node over the tailnet, with the caller's headers and body and its own node ID and secret. The main node accepts forwarded writes on `CLUSTER_PORT` from known nodes only and answers them as if they came in directly. A forwarded write the main node may already have applied is never sent twice: a failure after sending answers `502 UpstreamFailure`.
  - When the main node can't be reached, writes wait and go out in arrival order once it is back. After `WRITE_QUEUE_SECONDS` (default 90) a waiting write fails with `503 ReadOnly`, and the node refuses writes the same way until a ping to the main node succeeds again. A node that is no longer main sends the caller on to the current one.
  - Event sockets get a `writeState` frame on connect and on every change between `normal`, `queued` and `readOnly`.
  - The main node answers `GET /cluster/ping` on `CLUSTER_PORT` while it holds the main role.

### Patch Changes

- 149e2ca: Steer callers to new regions without `CLOUDFLARE_GEO_REGIONS`. Common region IDs such as `eu`, `us-east`, `us-central`, `us-west`, `asia` and `au` map to Cloudflare regions on their own, and each Cloudflare region gets its pools closest first. `CLOUDFLARE_GEO_REGIONS` now overrides single regions, and a region without a mapping logs `cloudflare.regionUnmapped`.
- 19f118e: Run the main node behind an existing Traefik. Caddy in `docker-compose.scaled.yml` now starts only with the `caddy` profile. `deploy/traefik/compose.traefik.yml` joins the AppView to Traefik's network (`TRAEFIK_NETWORK`, default `dokploy-network`) and routes `PUBLIC_HOST` and `API_HOST` to it with `TRAEFIK_CERT_RESOLVER` (default `letsencrypt`) on `TRAEFIK_ENTRYPOINT` (default `websecure`). The `uptime-kuma` playbook only reloads Caddy where it runs.
- Updated dependencies [aadf535]
- Updated dependencies [75c544f]
- Updated dependencies [1205701]
- Updated dependencies [6605f3d]
- Updated dependencies [ac153a2]
- Updated dependencies [573ec8e]
- Updated dependencies [070ae7a]
- Updated dependencies [43899d5]
  - @colibri-social/appview-db@0.23.0
  - @colibri-social/notifications@1.10.0
  - @colibri-social/blobs@0.3.0
  - @colibri-social/voice@0.5.0
  - @colibri-social/space-sync@0.8.0
  - @colibri-social/telemetry@0.2.0
  - @colibri-social/community@2.15.2
  - @colibri-social/projections@1.15.2

## 2.36.0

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

### Patch Changes

- 19be678: Update Spaces support to the November 5 alpha (`0.0.0-spaces-alpha-20261105160032`). STAR archives from `getRepo` use the new control-byte framing through the `@atproto/space` helpers, so the AppView needs a PDS on the same alpha. `@atproto/star` is pinned to the alpha build, because its caret range otherwise resolves to a broken `0.0.0-stage` release. The vendored atproto space lexicons move to `704b9e2a`, which adds `RepoTakendown` and `RepoDeactivated` to `getSpaceCredential` and `listRepos`. A suspended space keeps its synced data and retries, as before.
- Updated dependencies [aea9292]
- Updated dependencies [19be678]
  - @colibri-social/lexicons@2.37.0
  - @colibri-social/appview-db@0.22.0
  - @colibri-social/space@0.11.1
  - @colibri-social/space-sync@0.7.1
  - @colibri-social/community@2.15.1
  - @colibri-social/identity@0.3.2
  - @colibri-social/blobs@0.2.5
  - @colibri-social/notifications@1.9.1
  - @colibri-social/projections@1.15.1

## 2.35.0

### Minor Changes

- d52006b: Add private user blocks. The `social.colibri.beta.actor.block` record lives in the personal preferences space, one record per blocked DID, and `social.colibri.beta.actor.putBlocks` pushes the whole list to the AppView. `defs#preferences` gains `blocks`, so `getPreferences` and the live preferences event carry it. A blocked author's messages produce no notification or push for the blocker, a ping from them no longer brings the blocker back into a thread they left, and their existing notifications leave the blocker's inbox, unread count and badge. The new `blocks` table is added by migration 0033 and is purged on account deletion.
- 9d42e5c: Add the `setConsumerPreference` voice frame. A viewer sets the highest simulcast or SVC layer it wants for one of its consumers and can pause it while its tile is off screen. A viewer pause survives `resumeConsumer` and undeafen, and deafen still keeps audio paused. Screen share video gets twice the priority of cameras when bandwidth is short, and send transports cap incoming media at 20 Mbps.
- e3aa164: Hold back push notifications while the recipient is active on another device. Clients send the new `activity` sync frame while they are visible and focused, and each one keeps the account active for 5 minutes. Notification rows still land, so unread and mention badges keep counting. A message in a channel that any of the account's devices has open skips both the row and the push.
  
  Track the channel in view and the activity per connection in the new `presence_connections` table, so one device no longer overwrites another's view. Connections refresh their row every 30 seconds, and rows older than 2 minutes are ignored and swept at startup, which clears views left behind by a restart. The `viewing_channel` column on `user_presence` is dropped.
  
  Voice channel messages and edits no longer push to anyone, since the only people they reached were the call's participants. The notification rows stay.
- e3aa164: Address reactions and replies by full record URI. `social.colibri.beta.reaction` gains an optional `uri` and `social.colibri.beta.message` an optional `parentUri`, next to the existing `target` and `parent` references. The projections read the URI first and fall back to the reference when the URI is missing, unparseable, in another space, or in another collection. `bridge.addReaction` takes an optional `uri`, and `bridge.postMessage` and `bridge.importMessages` take an optional `parentUri`. Records the community writes for a bridge carry both forms.
  
  `reactionEvent` gains `uri` for the target message and `reaction` for the reaction record itself, and its `target` now follows the URI when the record has one. Deleting a reaction record now publishes a `reactionEvent` with `event: "delete"`. A `messageEvent` delete carries `subjectUri`. `RecordDelete` in `@colibri-social/space-sync` carries the removed record's `previous` value when the store held it. `@colibri-social/space` adds `sameSpaceRecordPointer`, `tryParseSpaceRecordUri` and `trySpaceRecordUri`.

### Patch Changes

- 9d42e5c: Keep screen share sound playing when the person sharing mutes their own microphone. A self-mute now pauses only the microphone producer. A server mute still pauses every audio producer, whatever source it claims.
- Updated dependencies [d52006b]
- Updated dependencies [9d42e5c]
- Updated dependencies [e3aa164]
- Updated dependencies [e3aa164]
- Updated dependencies [9d42e5c]
  - @colibri-social/lexicons@2.36.0
  - @colibri-social/appview-db@0.21.0
  - @colibri-social/projections@1.15.0
  - @colibri-social/notifications@1.9.0
  - @colibri-social/voice@0.4.0
  - @colibri-social/space@0.11.0
  - @colibri-social/space-sync@0.7.0
  - @colibri-social/community@2.15.0
  - @colibri-social/blobs@0.2.4

## 2.34.0

### Minor Changes

- 7480051: Add the `setSpeaking` voice frame. A client that sends it decides its own speaking state, and the server stops using the audio level for that member. Clients that never send it keep the level-based state. Muting, by the member or a moderator, always clears the speaking state. Every speaking change now also goes out as a `voiceEvent` with `event: "speaking"` on the community's live feed.
- a6eb9be: Add the `codecUnsupported` voice frame. When a viewer can't decode the video codec of a screen share, the SFU answers the viewer's `consume` with a `NotFound` error and sends `codecUnsupported` with the `producerId` to the sharer's session, at most once per producer. The sharer can then produce the screen share again with a more widely supported codec. Microphone and camera consumption are unchanged.
- b3f77f4: Update Spaces support to the October 29 alpha (`0.0.0-spaces-alpha-20261029171913`). The vendored atproto lexicons move to `5d88b414` and replace `com.atproto.simplespace` with the `com.atproto.space` lifecycle methods and the `memberspace`, `managedspace` and `personalspace` policies. `PdsClient.createSpace` and `updateSpace` take a single `policy`, built with `memberspacePolicy` or `managedspacePolicy`. Community profile spaces are created as a member space with `publicRead`, and every other community space as a managed space. The AppView serves `com.atproto.managedspace.checkUserAccess`, treats `SpaceNotFound` from `getSpaceCredential` as a refusal, and on startup moves existing profile spaces to the public member space policy.

### Patch Changes

- Updated dependencies [7480051]
- Updated dependencies [a6eb9be]
- Updated dependencies [e2936c1]
- Updated dependencies [b3f77f4]
  - @colibri-social/lexicons@2.35.0
  - @colibri-social/voice@0.3.0
  - @colibri-social/space@0.10.0
  - @colibri-social/community@2.14.0
  - @colibri-social/notifications@1.8.13
  - @colibri-social/projections@1.14.2
  - @colibri-social/blobs@0.2.3
  - @colibri-social/space-sync@0.6.3

## 2.33.0

### Minor Changes

- f583cda: Store a volume for in-app sound effects with the other client preferences, so the setting follows you across devices

### Patch Changes

- 4ab879d: Fix channel reordering after a channel was deleted, and repair every category's channel order on startup and on each reorder. A new channel now takes its category's visibility rules as soon as it syncs. Messages edited outside Colibri now show as edited, a second reaction record with the same emoji no longer leaves a stale reaction behind, and links that point straight at an image, SVG included, now preview as that image.
- 1d1e179: Keep delivering a channel's events after a client releases its own hold on a channel that its community subscription still grants. Releasing a channel now drops only the explicit hold, and unsubscribing a community drops only the channels it granted.
- 9ab78a0: Stop a full repo resync from notifying, pushing or streaming messages that were already indexed unchanged. Only new or changed records go through the notification pipeline.
- 28372a2: Fix attachments, avatars and role images that failed to load after a repo was synced for the first time, such as messages in a new channel or thread. On startup, the AppView resyncs every repo stored with a broken blob reference.
- Updated dependencies [4ab879d]
- Updated dependencies [9ab78a0]
- Updated dependencies [f583cda]
- Updated dependencies [28372a2]
- Updated dependencies [4ab879d]
  - @colibri-social/projections@1.14.1
  - @colibri-social/embeds@0.2.1
  - @colibri-social/space-sync@0.6.2
  - @colibri-social/lexicons@2.34.0
  - @colibri-social/appview-db@0.20.1
  - @colibri-social/voice@0.2.1
  - @colibri-social/community@2.13.2
  - @colibri-social/notifications@1.8.12

## 2.32.0

### Minor Changes

- ea8de44: Accept emoji role badges on `role.create` and `role.update`, and return them in role views. A custom emoji badge carries its name and image URL when the emoji index knows it.

### Patch Changes

- ea8de44: Send the first image of a message with its push, skip notifications, thread reopening and live updates for messages the time guard refuses, and store and return the `hideOwnerBadge` Space setting.
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
  - @colibri-social/projections@1.14.0
  - @colibri-social/appview-db@0.20.0
  - @colibri-social/lexicons@2.33.0
  - @colibri-social/community@2.13.1
  - @colibri-social/notifications@1.8.11

## 2.31.0

### Minor Changes

- 7097dbf: Let `social.colibri.beta.actor.putMutes` carry an optional `leftThreads` list next to `mutes`, which is now optional too. Each list a request carries replaces the stored copy, and a list it leaves out stays as it is. `getPreferences` returns the list as `leftThreads`. A user who left a thread gets no plain message notifications for it and drops out of its member list unless they follow it. A mention or a reply in the thread brings them back and removes the entry. The new `left_threads` table holds the list.
- 73d1143: Let owners host a community on an account of their own through OAuth, and move a community account off this AppView's PDS. `social.colibri.beta.community.authorizeHost` starts a sign-in as the community account, which adopts it as a new community or reconnects an existing one, and `getHostAuthorization` reports the outcome. `getHosting` tells administrators where the account lives and whether the AppView needs a new sign-in. `handOverHost` sets the owner's email on an account this AppView hosts and returns a new password that works for 60 minutes, after which the AppView replaces it unless the account moved. A community whose account moved to another server asks for a sign-in again, and its password is no longer reset on this AppView's PDS. Host sign-in needs `HOST_OAUTH_PRIVATE_KEY`, and `HOST_OAUTH_RETURN_URL` sets where the browser lands afterwards. The permission set for managing communities includes the four new methods.

### Patch Changes

- 3116a04: Read a custom emoji the index hasn't seen yet straight from its owner's PDS and refresh an owner's emoji catalog once it's an hour old. Send the full message, attachments and reply included, with each notification. Answer `listMessages` without waiting for link previews, profiles, or handle checks, and send late link previews as message updates. Keep link previews in the new `link_previews` table so they survive restarts.
- a3a2f09: Load only the reactions and labels a message page shows, and look up the community and the reader's permissions once per page.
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
  - @colibri-social/notifications@1.8.10
  - @colibri-social/space-sync@0.6.1
  - @colibri-social/space@0.9.0
  - @colibri-social/community@2.13.0
  - @colibri-social/blobs@0.2.2

## 2.30.0

### Minor Changes

- dd7a07e: Add `social.colibri.beta.emoji.getEmojis`, which returns up to 100 custom emoji by record URI across any number of repos in one request. Owners whose repo can't be read come back in `unreachable`. The method joins the `permissionCommunity` permission set next to `getCatalog`.

### Patch Changes

- Updated dependencies [dd7a07e]
  - @colibri-social/lexicons@2.31.0
  - @colibri-social/community@2.12.2
  - @colibri-social/notifications@1.8.9
  - @colibri-social/projections@1.13.5

## 2.29.0

### Minor Changes

- 0b325da: Update Spaces support to the October 22 alpha (`0.0.0-spaces-alpha-20261022141228`). Space credentials are requested with a JSON body and presented with the `Atproto-Space-Credential` scheme. Space hosts resolve through `#atproto_pds`. Commits and records are verified with MACs keyed against each author's `#atproto_kem` key, and full repos arrive as STAR archives. Accounts that haven't published a KEM key can't be synced until their PDS publishes one.

### Patch Changes

- aea592c: Keep the list of legacy communities a user removed from their sidebar when storing and serving client preferences
- Updated dependencies [aea592c]
- Updated dependencies [0b325da]
  - @colibri-social/lexicons@2.30.0
  - @colibri-social/projections@1.13.4
  - @colibri-social/appview-db@0.18.1
  - @colibri-social/space@0.8.0
  - @colibri-social/space-sync@0.6.0
  - @colibri-social/identity@0.3.0
  - @colibri-social/community@2.12.1
  - @colibri-social/notifications@1.8.8
  - @colibri-social/blobs@0.2.1

## 2.28.0

### Minor Changes

- 817469f: Run legacy community migrations as resumable background jobs that copy bans, serve legacy message history read-only in the migrated channels, mark that history as read for every member and retire the legacy community record when done. A community whose account this AppView can't sign in to moves into a newly provisioned account built from its public records, and its legacy record stays as it is
- dc2a71b: Add `lastMessage` to `social.colibri.beta.thread.defs#threadView`, the latest message in the thread the requesting user may see, in the `channelSummary` shape channel previews use

### Patch Changes

- 38045e1: Serve images inside a forwarded message after it moves to another channel or thread
- dc2a71b: Serve attachment images whose stored blob reference is nested, and store blob references in one plain form
- 4753bda: Mark every channel a new member can read as read when they join a community or their application is approved
- 817469f: Serve Space banners as a 2:1 `spaceBanner` image variant so they fill the Space header without being cropped twice
- Updated dependencies [817469f]
- Updated dependencies [817469f]
- Updated dependencies [dc2a71b]
- Updated dependencies [817469f]
- Updated dependencies [dc2a71b]
  - @colibri-social/appview-db@0.18.0
  - @colibri-social/community@2.12.0
  - @colibri-social/lexicons@2.29.0
  - @colibri-social/projections@1.13.3
  - @colibri-social/blobs@0.2.0
  - @colibri-social/notifications@1.8.7

## 2.27.0

### Minor Changes

- 5fd5282: Add `gifLoopLimit` to `social.colibri.beta.actor.defs#clientPreferences`, the number of times a GIF in chat plays before it pauses

### Patch Changes

- Updated dependencies [5fd5282]
  - @colibri-social/lexicons@2.28.0
  - @colibri-social/community@2.11.5
  - @colibri-social/notifications@1.8.6
  - @colibri-social/projections@1.13.2

## 2.26.0

### Minor Changes

- 572ef3b: Add `moveTo` to `social.colibri.beta.voice.moderate` and the `moved` voice signal frame, so moderators can move members between voice channels

### Patch Changes

- bfc8ebe: Track presence in channel per-device
- 42b0ba6: Retries failed handle verifications after 5 minutes, so new accounts no longer show `handle.invalid` for a day
- Updated dependencies [42b0ba6]
- Updated dependencies [572ef3b]
  - @colibri-social/identity@0.2.2
  - @colibri-social/lexicons@2.27.0
  - @colibri-social/community@2.11.4
  - @colibri-social/notifications@1.8.5
  - @colibri-social/projections@1.13.1

## 2.25.0

### Minor Changes

- cb51fa0: Moderators and owners can keep messages a moderator hid out of view, everywhere or in single Spaces. `actor.clientPreferences` and `actor.defs#clientPreferences` gain an optional `hideModeratedMessages` flag. The new `actor.spaceModeration` record, keyed by the community DID, overrides it for one community, and `actor.putSpaceModeration` pushes it with `hideModeratedMessages` or `remove`. `actor.defs#preferences` lists the overrides in `spaceModerations`, and the account permission set covers the new record and procedure. The AppView stores the overrides in the new `space_moderations` table.

### Patch Changes

- Updated dependencies [cb51fa0]
  - @colibri-social/lexicons@2.26.0
  - @colibri-social/appview-db@0.17.0
  - @colibri-social/projections@1.13.0
  - @colibri-social/community@2.11.3
  - @colibri-social/notifications@1.8.4

## 2.24.0

### Minor Changes

- daa5699: A status can be emoji-only or use a custom emoji. `actor.defs#status` makes `text` optional and gains an optional `customEmoji` ref to a custom emoji record. `actor.setStatus` accepts `customEmoji` and `removeCustomEmoji`. The AppView keeps a status that has only an emoji, stores the custom emoji ref in the new `user_presence.status_custom_emoji` column, and rejects a uri that doesn't name an emoji record.

### Patch Changes

- Updated dependencies [daa5699]
  - @colibri-social/lexicons@2.25.0
  - @colibri-social/appview-db@0.16.0
  - @colibri-social/community@2.11.2
  - @colibri-social/notifications@1.8.3
  - @colibri-social/projections@1.12.2

## 2.23.0

### Minor Changes

- 8eba18b: Link previews carry more of what a page declares. `linkEmbed` gains `themeColor`, `layout`, `provider`, `author`, `publishedAt`, a `media` gallery and a `post` with formatted text, a content warning, engagement counts, a quoted post and the source language of a translation. The AppView reads `theme-color`, `twitter:card`, repeated `og:image` tags, the site icon and `article:published_time`, follows oEmbed links, resolves Mastodon statuses behind ActivityPub alternate links, and resolves X and fixer-domain post links through the FxEmbed API, honoring a trailing language code as a translation request.

### Patch Changes

- 8eba18b: Store messages and reactions sent in voice channel chats, only push voice chat notifications and edits to people in the call, and add the `inboxPresentation` client preference
- Updated dependencies [8eba18b]
- Updated dependencies [8eba18b]
  - @colibri-social/lexicons@2.24.0
  - @colibri-social/embeds@0.2.0
  - @colibri-social/projections@1.12.1
  - @colibri-social/appview-db@0.15.1
  - @colibri-social/notifications@1.8.2
  - @colibri-social/community@2.11.1

## 2.22.0

### Minor Changes

- 54abd78: Reactions can name the emoji record behind a custom shortcode. `social.colibri.beta.reaction` accepts an optional `customEmoji` reference, and `reactionView` and the live `reactionEvent` carry it. A reaction view reports the reference from the earliest reaction that named one.
- 54abd78: Threads can be closed and locked. `social.colibri.beta.thread.update` accepts `closed` and `locked`, and thread views carry `closedAt`, `locked` and the new `canEdit`, `canClose`, `canDelete` and `canLock` viewer flags. The member who opened a thread can rename, close, reopen and delete it while they can still read it. Members with `thread.manage` can do all of that on any thread and can lock it, which leaves writing to them alone. A new message in a closed thread reopens it.

### Patch Changes

- 54abd78: Channel and thread `unreadMentions` count replies to the viewer as well as mentions.
- Updated dependencies [54abd78]
- Updated dependencies [54abd78]
- Updated dependencies [2cb2fa1]
  - @colibri-social/lexicons@2.23.0
  - @colibri-social/appview-db@0.15.0
  - @colibri-social/projections@1.12.0
  - @colibri-social/community@2.11.0
  - @colibri-social/notifications@1.8.1

## 2.21.0

### Minor Changes

- 384edf8: Every community has a Members role that everyone holds from the moment they join, so members can start threads. It can be edited but not deleted or taken away from anyone, it can't be mentioned, and communities and members missing it get it back automatically

### Patch Changes

- 384edf8: Notifications, push banners and edit pushes for bridged messages show the remote author's name and avatar instead of the community. `hydrateNotifications` takes a `NotificationAuthors` object with an optional `resolveMessageAuthor`, and `deliverMessageEdited` accepts a sender per recipient
- 384edf8: `blob.get` streams large blobs while it checks their CID, so the AppView no longer holds whole videos in memory. A CID mismatch found at the end aborts the connection. The blob cache only keeps blobs up to 16 MB, keys entries by DID, space and CID, and shares one upstream fetch between concurrent requests for the same blob. Blobs outside the media types are served as sandboxed `application/octet-stream` downloads, and missing and rejected blobs are logged with a code. `XrpcClient.stream` applies its timeout to the response headers only and aborts a body that sends nothing for `idleTimeoutMs`, 30 seconds by default
- 384edf8: Link previews for YouTube come from YouTube's oEmbed endpoint. Watch, `youtu.be`, Shorts, live, embed, mobile and YouTube Music links resolve to one canonical watch URL that keeps a `t` timestamp. The preview shows the video title, the channel name as its description, "YouTube" as the site name, and the largest available thumbnail with its real dimensions, vertical for Shorts where YouTube has one. When oEmbed refuses a video, the preview falls back to the watch page with a consent cookie and `hl=en`, and a consent page fails the preview. Every outbound embed fetch sends `accept-language: en-US,en;q=0.9`, and page fetches send an HTML `accept` header. Failed unfurls are logged with a code.
- Updated dependencies [384edf8]
- Updated dependencies [384edf8]
- Updated dependencies [384edf8]
- Updated dependencies [384edf8]
  - @colibri-social/notifications@1.8.0
  - @colibri-social/lexicons@2.22.0
  - @colibri-social/appview-db@0.14.0
  - @colibri-social/projections@1.11.0
  - @colibri-social/community@2.10.0
  - @colibri-social/blobs@0.1.0
  - @colibri-social/space@0.7.0
  - @colibri-social/embeds@0.1.0
  - @colibri-social/space-sync@0.5.4

## 2.20.0

### Minor Changes

- 3e21750: `thread.listMembers` lists who belongs to a thread: the author of the anchor message, everyone who posted in it or had messages moved into it, everyone mentioned in it directly or through a role they hold, and everyone who follows it

### Patch Changes

- Updated dependencies [3e21750]
  - @colibri-social/lexicons@2.21.0
  - @colibri-social/notifications@1.7.0
  - @colibri-social/community@2.9.2
  - @colibri-social/projections@1.10.1

## 2.19.0

### Minor Changes

- d2236e7: `social.colibri.beta.channel.defs#channelSummary` has an optional `facets` array with the latest message's annotations, so channel list previews can render custom emoji. Custom emoji the community's policy disallows are left out.
- d2236e7: Users can follow a custom emoji pack or a single custom emoji. A follow is a private `social.colibri.beta.emoji.follow` record in the user's preferences space that points at the owner's pack or emoji, so renames, new images and pack membership changes reach followers.
  
  - `emoji.putFollow` pushes a follow record to the AppView, and a call without `subject` removes it.
  - `emoji.getLibrary` returns the user's own emoji plus everything they follow, each with an `available`, `missing` or `unreachable` state.
  - `emojiLibraryEvent` carries the whole library to a user's connections when their own emoji change, their follows change, or the owner of something they follow changes their emoji. It replaces `emojiEvent` for a user's own emoji, and `emojiEvent` now only covers community emoji.
  - `emojiView` no longer has `copyOf`.
  - The account permission set covers the follow record, `emoji.putFollow` and `emoji.getLibrary`, so existing sessions ask for consent again on their next sign-in.

### Patch Changes

- 2881825: `social.colibri.beta.blob.get` responses allow any web origin to read them, so clients can fetch signed media links from script and read range headers
- Updated dependencies [d2236e7]
- Updated dependencies [d2236e7]
  - @colibri-social/lexicons@2.20.0
  - @colibri-social/appview-db@0.13.0
  - @colibri-social/projections@1.10.0
  - @colibri-social/emoji@0.2.0
  - @colibri-social/community@2.9.1
  - @colibri-social/notifications@1.6.2

## 2.18.0

### Minor Changes

- 56da297: Communities can have custom emoji and emoji packs. They're stored as Bluemoji records in the community's own repo, any repo's emoji can be listed with `emoji.getCatalog`, and changes reach clients live through `emojiEvent`.

### Patch Changes

- Updated dependencies [56da297]
  - @colibri-social/lexicons@2.19.0
  - @colibri-social/appview-db@0.12.0
  - @colibri-social/community@2.9.0
  - @colibri-social/space@0.6.0
  - @colibri-social/emoji@0.1.0
  - @colibri-social/notifications@1.6.1
  - @colibri-social/projections@1.9.4
  - @colibri-social/blobs@0.0.8
  - @colibri-social/space-sync@0.5.3

## 2.17.0

### Minor Changes

- bf32399: Adds optional `width` and `height` to message attachments. The AppView passes them through to `width` and `height` on attachment views when both are positive integers.
- 25670ca: Clearing the inbox now clears it on every device, the channel list shows each channel's latest message in one request, jumping to an older message opens right at it, notifications name their thread, and the invites list updates live.
- 7d1d763: Fills `embeds` on message views with link previews for up to five links per message, skipping links the author suppressed. Reads wait up to 2 seconds for previews that aren't cached yet. Live message events go out right away and are followed by an `update` event once a pending preview resolves. Direct image and video links become image or video embeds without fetching a page. Previews stay cached for 6 hours, and failed links are retried after 5 minutes.
- 8e4e6c1: Adds `social.colibri.beta.notification.markReadFromNotification`, an unauthenticated procedure that marks a channel or thread read from a signed push token, and grants it in `social.colibri.beta.permissionPush`. Push payloads carry `type`, `kind`, `spaceName`, `placeName`, `subtitle`, `body`, `badge`, `readUrl` and `readToken`. APNs alerts use the author as title, the in-app subtitle, the unread badge, `ping.caf` and the `message` category. Reading a channel, deleting a message and editing a message send `read`, `delete` and `edit` background pushes to APNs and FCM devices. Set `PUSH_ACTION_SECRET` to sign the read tokens.
- bf32399: Adds optional `camera` and `screen` flags to `social.colibri.beta.actor.defs#voiceState`. The AppView sets them from each participant's video producers and sends a voice `update` event to the community when a camera or screen share starts or stops, so clients can show who is sharing in channels they haven't joined.

### Patch Changes

- Updated dependencies [bf32399]
- Updated dependencies [25670ca]
- Updated dependencies [8e4e6c1]
- Updated dependencies [bf32399]
  - @colibri-social/lexicons@2.18.0
  - @colibri-social/notifications@1.6.0
  - @colibri-social/appview-db@0.11.0
  - @colibri-social/voice@0.2.0
  - @colibri-social/community@2.8.4
  - @colibri-social/projections@1.9.3

## 2.16.0

### Minor Changes

- 9034d25: `social.colibri.beta.message#attachment` takes an optional `alt` string of up to 2000 graphemes. `social.colibri.beta.channel.defs#attachmentView` serves it when the author set one.
- 9034d25: `social.colibri.beta.actor.profile` takes an optional `pronouns` string of up to 64 graphemes. The profile view in `social.colibri.beta.actor.defs` serves the resolved `pronouns`, which fall back to the Bluesky profile's pronouns when `syncBluesky` is on and the Colibri record sets none.

### Patch Changes

- Updated dependencies [9034d25]
- Updated dependencies [9034d25]
- Updated dependencies [58b7b76]
  - @colibri-social/lexicons@2.17.0
  - @colibri-social/community@2.8.3
  - @colibri-social/notifications@1.5.2
  - @colibri-social/projections@1.9.2

## 2.15.0

### Minor Changes

- 3f9768e: `social.colibri.beta.channel.update` takes `removeLinkEmbeds`, which clears a channel's link preview setting so the community default applies again. A `linkEmbeds` value in the same call takes precedence.

### Patch Changes

- Updated dependencies [3f9768e]
  - @colibri-social/lexicons@2.16.0
  - @colibri-social/community@2.8.2
  - @colibri-social/notifications@1.5.1
  - @colibri-social/projections@1.9.1

## 2.14.0

### Minor Changes

- ac08881: Adds an optional `spoiler` flag to `social.colibri.beta.message#attachment` and `social.colibri.beta.channel.defs#attachmentView`. The AppView copies the flag from each stored attachment into the message and forward views it serves.
- ac08881: Adds per-user state that follows a user across devices:
  
  - `social.colibri.beta.actor.clientPreferences` holds client settings such as gesture controls, theme, link options, the Bluesky client, developer mode, voice view options and experiments.
  - `social.colibri.beta.actor.composerState` holds emoji usage, skin tone and recent GIFs.
  - `social.colibri.beta.actor.spaceNotification` sets a notification level for one community, keyed by its DID. `social.colibri.beta.actor.putSpaceNotification` pushes it to the AppView.
  - `notificationLevel` accepts `nothing`, which drops every notification, mentions included.
  - `social.colibri.beta.actor.mute` accepts `#mutedThread` subjects.
  
  `putSettings` takes `clientPreferences` and `composerState`, and `getPreferences`, `putSettings` and `preferencesEvent` return them together with `spaceNotifications`. Notification fan-out uses a community's level over the global one. The account permission set covers the new collections and procedure.

### Patch Changes

- 4eac24a: Fixes message paging past the second page. `channel.listMessages` and thread message lists now return a cursor on every page that has more messages after it, in both directions, so clients can load a channel's full history.
- Updated dependencies [ac08881]
- Updated dependencies [ac08881]
- Updated dependencies [ac08881]
  - @colibri-social/lexicons@2.15.0
  - @colibri-social/space-sync@0.5.2
  - @colibri-social/appview-db@0.10.0
  - @colibri-social/projections@1.9.0
  - @colibri-social/notifications@1.5.0
  - @colibri-social/community@2.8.1

## 2.13.0

### Minor Changes

- d698add: Adds ownership transfer, category permissions and a custom emoji facet. The new `community.transferOwnership` procedure gives a member every protected owner role the caller holds and then removes those roles from the caller, who keeps their other roles. The category record, `category.create`, `category.update` and the category view gain `ownerOnly`, `allowedRoles`, `allowedMembers`, `visibleToRoles` and `visibleToMembers`, and the view adds `private`. A channel in a category inherits the category's read audience unless it sets its own `visibleToRoles` or `visibleToMembers`, and inherits its posting rules unless it sets its own `ownerOnly`, `allowedRoles` or `allowedMembers`. Space credentials, channel lists and live events all follow the inherited rules. The rich text facet gains `#customEmoji`, which points at an emoji record by `uri` and `cid` over the emoji's fallback text, and bridged messages keep that fallback text. The community settings record, `community.update` and the community view gain `customEmoji`, which is `all`, `local` or `none`. Message views drop custom emoji facets the community's policy disallows and keep the fallback text under them.
- d698add: Keeps read state in step across a user's sessions. The new `sync.defs#readCursorEvent` carries a community and the read cursors that moved, and `channel.putReadCursors` sends it to every session of the caller. A read record that arrives through sync sends it too. `putReadCursors` and the read record projection keep the newer cursor per channel or thread, and leave channels the write omits untouched, so a cursor from a stale device never moves read state backwards. The `@colibri-social/projections` package exports the merge as `mergeReadCursors`. Following or unfollowing a thread sends the follower's sessions a `threadEvent` update with their new viewer state. A `seenEvent` sent for `notification.updateSeenForMessage` names the message in a new optional `message` field, so other sessions can clear that notification.
- d698add: Lets the other side of a bridge disconnect it. `/colibri disconnect` disconnects a Discord server from Colibri, with an optional `community` option that autocompletes the communities the server is paired with. `BridgeContext` gains `connections()`, which lists a remote space's registrations, and `disconnect()`, which leaves all of them or the one community given and counts a registration already revoked in Colibri as disconnected. Bridge registration views carry an optional `communityName`.

### Patch Changes

- 94d8628: Keeps the last cached profile when refreshing it from the PDS fails, so a rate limit or timeout no longer returns a blank profile or overwrites the cache
- Updated dependencies [d698add]
- Updated dependencies [d698add]
- Updated dependencies [d698add]
  - @colibri-social/lexicons@2.14.0
  - @colibri-social/appview-db@0.9.0
  - @colibri-social/projections@1.8.0
  - @colibri-social/community@2.8.0
  - @colibri-social/notifications@1.4.1

## 2.12.0

### Minor Changes

- 8e3c854: Adds direct APNs push for iOS and macOS, configured with `APNS_KEY`, `APNS_KEY_ID` and `APNS_TEAM_ID`, and includes the sender's name and avatar in every push.
- 6b3d5ef: Adds role badges and a Space-wide name colour override. A role carries an optional `badge`, either an icon from the client's curated set with an optional colour or an uploaded image of up to 256 KB. `role.create` and `role.update` take an icon badge, `role.update` clears one with `removeBadge`, and the new `role.putBadgeImage` uploads an image badge as the community. Role views return the badge with image badges served through a signed members-space link. The community settings record, `community.create`, `community.update` and the community view gain `overrideUserNameColors`, which hides members' own name colours in chat so only role colours show, and a member without a coloured role gets the default name colour.
- 6b3d5ef: Raises the status text limit from 32 to 64 bytes and adds `expiresAt` and `showWhileOffline` to the status. `actor.setStatus` takes both fields and clears an expiry with `removeExpiresAt`. Presence views and events leave out a status once its expiry has passed. `showWhileOffline` defaults to false and is passed through for clients to apply.

### Patch Changes

- bb5a859: Serves community pictures and banners from the profile space through per-viewer signed links, and answers a missing public blob with 404.
- f7b360b: Allows the `sentry-trace` and `baggage` request headers in CORS preflights, so browsers can call `com.atproto.identity.resolveHandle` directly and users with DNS-only handles can sign in
- 5640cde: Stops retrying sync for authors whose DID document has no `#atproto_pds` service, and logs the message and cause of every `error` field.
- 08eebc0: Routes pushes for thread messages to the parent channel and thread, and sends Android pushes as data-only messages so tapping one opens the right message.
- ef70f83: Targets the 2026-10-01 atproto Spaces alpha. Space credentials are bound with HTTP Message Signatures and carry the audience of each request, a revoked or rejected credential is replaced once through a fresh delegation, sync follows `spaceRev` and catches up from `listRepos` after a gap, and `createSpace` sends `spaceType`. The vendored space lexicons move to atproto `679724ad`.
- Updated dependencies [8e3c854]
- Updated dependencies [bb5a859]
- Updated dependencies [5640cde]
- Updated dependencies [08eebc0]
- Updated dependencies [6b3d5ef]
- Updated dependencies [ef70f83]
- Updated dependencies [6b3d5ef]
  - @colibri-social/appview-db@0.8.0
  - @colibri-social/lexicons@2.13.0
  - @colibri-social/notifications@1.4.0
  - @colibri-social/blobs@0.0.7
  - @colibri-social/identity@0.2.1
  - @colibri-social/space-sync@0.5.1
  - @colibri-social/projections@1.7.0
  - @colibri-social/community@2.7.0
  - @colibri-social/space@0.5.0

## 2.11.1

### Patch Changes

- 326c689: Adds `bridge.leave` and `bridge.replaceAvatar`, so a bridge revokes its registration when a Discord server removes it, purges its local data for revoked registrations, and swaps a changed avatar on the author's earlier bridged records
- Updated dependencies [326c689]
  - @colibri-social/community@2.6.1
  - @colibri-social/lexicons@2.12.1
  - @colibri-social/notifications@1.3.3
  - @colibri-social/projections@1.6.1

## 2.11.0

### Minor Changes

- 6e75d20: Adds bridges that relay channels, their threads, mentions, forwards and optionally moderation between a community and another chat service, starting with Discord, and can import a channel's earlier history, and indexes a message or reaction only when its author may post in that channel
- c80c110: Adds the optional `DEFAULT_COMMUNITY_DID` setting, which `describeServer` reports as `defaultCommunity` so clients can join new users to it

### Patch Changes

- 88fba3e: Jetstream now drops a cursor the server rejects as too old and keeps a single reconnect in flight
- 68649af: The appview answers XRPC errors itself, so client errors no longer print a stack trace to the console
- c13dd17: The sync engine can now ask the appview whether a space is renewable at all, and parks the ones that are not without warning on every startup
- a949e8a: The notification routes now accept a thread space, so unseen counts and seen markers work inside threads
- Updated dependencies [6e75d20]
- Updated dependencies [c80c110]
- Updated dependencies [c13dd17]
- Updated dependencies [d8e32d1]
  - @colibri-social/appview-db@0.7.0
  - @colibri-social/community@2.6.0
  - @colibri-social/identity@0.2.0
  - @colibri-social/lexicons@2.12.0
  - @colibri-social/projections@1.6.0
  - @colibri-social/space@0.4.0
  - @colibri-social/space-sync@0.5.0
  - @colibri-social/notifications@1.3.2
  - @colibri-social/blobs@0.0.6

## 2.10.0

### Minor Changes

- 1ed3c64: Presence now carries one activity per service an actor shares from, including what they are playing on atmosphere.games

### Patch Changes

- Updated dependencies [1ed3c64]
  - @colibri-social/lexicons@2.11.0
  - @colibri-social/appview-db@0.6.0
  - @colibri-social/space@0.3.0
  - @colibri-social/community@2.5.2
  - @colibri-social/notifications@1.3.1
  - @colibri-social/projections@1.5.1
  - @colibri-social/blobs@0.0.5
  - @colibri-social/space-sync@0.4.1

## 2.9.0

### Minor Changes

- 4a7247d: A message can now carry a forwarded copy of another message, and the AppView serves it with its source channel or thread resolved

### Patch Changes

- b6f4239: Moved messages are now served at the correct point in time, not appended
- Updated dependencies [4a7247d]
- Updated dependencies [b6f4239]
  - @colibri-social/lexicons@2.10.0
  - @colibri-social/appview-db@0.5.0
  - @colibri-social/projections@1.5.0
  - @colibri-social/notifications@1.3.0
  - @colibri-social/community@2.5.1

## 2.8.0

### Minor Changes

- 58aea35: Give the owner role every permission, including ones added after the community was made: permission checks now treat the protected role the way they already treated the community itself, and a sweep at startup writes any missing permissions back onto the record
- 58aea35: Serve threads: a thread space projects to its own table, access follows the parent channel and the thread's own visibility, and the thread methods create, rename, repoint, delete and move messages between spaces. Notifications now check that the recipient may read the space, which stops a mention in a private channel or thread reaching someone outside it.

### Patch Changes

- 58aea35: Stamp the type on a thread's anchor message so getThread can serve it, keep a failing anchor lookup from taking the thread with it, carry the thread itself on activity frames so message counts stay current without a reload, and let a moved message be sent back to the channel it came from
- 58aea35: Let a thread follow the message it was opened from: thread.repoint takes an optional anchor so a rewritten message can be pointed at, and thread.moveMessages carries a thread whose anchor was moved into the destination channel
- 58aea35: Honour a write hint for any space the writer can read rather than only one it is subscribed to, so a message written into a thread nobody is watching is picked up at once, and announce a retracted move to both spaces so the message returns to its channel and leaves the thread without a reload
- Updated dependencies [58aea35]
- Updated dependencies [58aea35]
- Updated dependencies [58aea35]
  - @colibri-social/community@2.5.0
  - @colibri-social/lexicons@2.9.1
  - @colibri-social/appview-db@0.4.0
  - @colibri-social/notifications@1.2.0
  - @colibri-social/projections@1.4.0
  - @colibri-social/space-sync@0.4.0

## 2.7.2

### Patch Changes

- Updated dependencies [305fd99]
  - @colibri-social/lexicons@2.9.0
  - @colibri-social/community@2.4.1
  - @colibri-social/notifications@1.1.6
  - @colibri-social/projections@1.3.5

## 2.7.1

### Patch Changes

- 145f753: Show the wide link card for sites that ship an OpenGraph image without `og:image:width` and `og:image:height`
- b03c206: Exit on a fatal error so the container restarts clean, guard the async paths that could reach one, and cap the repo CAR buffer
- 4fe3ad3: Fixes a crash within the fetch handler
- Updated dependencies [145f753]
- Updated dependencies [b03c206]
- Updated dependencies [4fe3ad3]
  - @colibri-social/embeds@0.0.1
  - @colibri-social/space-sync@0.3.2
  - @colibri-social/voice@0.1.3

## 2.7.0

### Minor Changes

- 636530e: Find cover art for more tracks. Artwork resolution now tries MusicBrainz and Deezer alongside Cover Art Archive and iTunes, and `VIDEO_ARTWORK_ENABLED` adds a YouTube search for uploads no music database carries
- 64d9500: Improve actor hydration, cache handle/identity resolution, fix listMembers `cursor` and `role` parameters usage, `getUnseen` index building improvements, add `space` to `notifications_unseen_idx`
- d7c4b6f: Stop invitations from bypassing join approval
- 2b382d8: Read listening activity from rocksky.app and atradio.fm alongside teal.fm, and pick up the `fm.teal.alpha.actor.status` records a lot of accounts write instead of the current collection

### Patch Changes

- 1d48890: Stop retrying spaces the AppView cannot mint a credential for. A space that fails with `noDelegationToken` now goes dormant instead of retrying `registerNotify` every minute and failing every sweep, and a fresh grant from the client wakes it again. A space whose owning community is gone is dropped outright, and purging a community now tells the sync engine so its spaces leave the registration map
- 5c3cf2b: Only use a YouTube still when the video is the scrobbled track. Title and channel must both match, and anything short of that falls back to the activity icon
- Updated dependencies [1d48890]
- Updated dependencies [64d9500]
- Updated dependencies [d7c4b6f]
- Updated dependencies [f0d57a4]
  - @colibri-social/space-sync@0.3.1
  - @colibri-social/appview-db@0.3.0
  - @colibri-social/identity@0.1.0
  - @colibri-social/notifications@1.1.5
  - @colibri-social/community@2.4.0
  - @colibri-social/lexicons@2.8.0
  - @colibri-social/projections@1.3.4

## 2.6.0

### Minor Changes

- eebf5ef: Show what someone is listening to when they turn on shareActivity, read from the teal.fm records on their own account

### Patch Changes

- Updated dependencies [eebf5ef]
  - @colibri-social/lexicons@2.7.0
  - @colibri-social/appview-db@0.2.1
  - @colibri-social/projections@1.3.3
  - @colibri-social/community@2.3.2
  - @colibri-social/notifications@1.1.4

## 2.5.1

### Patch Changes

- f67763b: Tell an invited user they are banned, and keep moderation log entries to the moderators
- 45707d5: Leave a channel read when the newest message in it is your own
- 1669210: Wait for every mediasoup worker subprocess to exit before the appview process does, so a restart no longer fails on ports the old workers still hold
- 16a342d: Announce a voice join as soon as the peer joins, not when it creates its first transport
- f67763b: Ask Opus for DTX alongside inband FEC, and cap the initial outgoing bitrate estimate
- Updated dependencies [bad9064]
- Updated dependencies [1669210]
- Updated dependencies [16a342d]
- Updated dependencies [f67763b]
  - @colibri-social/lexicons@2.6.0
  - @colibri-social/voice@0.1.2
  - @colibri-social/community@2.3.1
  - @colibri-social/notifications@1.1.3
  - @colibri-social/projections@1.3.2

## 2.5.0

### Minor Changes

- b1bbb1a: Scope channel events and live delivery to the people who may read the channel
- 321e7dc: Tell every member when a community is deleted and drop its data straight away, so it stops being listed and stops being served the moment its owner deletes it instead of lingering until its PDS reports the deletion. Deleting a community now also deletes its channel spaces, and a community whose profile space disappears out of band is reconciled the same way.

### Patch Changes

- 38dc331: Sign an attachment's media link for each recipient of a live message event, so a blob in a permissioned space loads without waiting for a reload. Declare the viewer, exp and sig params on social.colibri.beta.blob.get
- dc9ea5c: Reconcile a mute by its subject rather than its record key, so the immediate `actor.putMutes` push and the later repo sync of the same mute no longer collide on the one-mute-per-subject index and strand the user's preferences space with an unapplied cursor
- b1e2b73: Run each actor's presence transitions in order, so a socket that opens and closes in quick succession can no longer swallow the offline broadcast and leave that member listed as online for everyone else
- dc9ea5c: Default the SFU's RTC port range to 40000-40100, the range the compose file publishes. With neither `SFU_RTC_MIN_PORT` nor `SFU_RTC_MAX_PORT` set, transports took a port from mediasoup's own 10000-59999 default, so almost every candidate pointed at a port nothing forwarded and calls failed to connect.
- f29b7d4: Publish the SFU's media port range for TCP as well as UDP, so the ICE over TCP fallback the SFU advertises can be reached. A port Docker does not forward drops the connection attempt without a reply, which fails ICE and leaves callers in silence.
- 324a3e6: Move commit verification and repo recovery onto worker threads, so a large repo no longer stalls message delivery for every other channel. Set SYNC_WORKER_THREADS to turn it on
- 07d1508: Give each account a single voice session. Joining a voice channel now retires that account's other voice sockets with a `superseded` reason, so a second device takes the call over instead of running alongside it, and nobody can sit in two channels at once. A handover within the same channel keeps the participant record, so the rest of the room sees the media move rather than a leave followed by a rejoin.
  
  Along with it, a set of voice fixes:
  
  - A frame the SFU cannot serve is answered with an error instead of rejecting unhandled, which could take the process down when Sentry was not configured.
  - A server mute now pauses every audio producer rather than only the one declaring `mic`, survives the muted account reconnecting, and can be applied before that account carries any media.
  - Voice connections release their topic subscriptions when they close, and frames from one socket are handled in order, so a socket can no longer leave a channel claiming it forever.
  - A transport mediasoup reports as closed or failed is closed rather than only forgotten, releasing its ports and its producers instead of replaying dead producers to everyone who joins.
  - The speaking indicator settles after the debounce window even when no further audio arrives, and clears when a speaker leaves mid-word.
  - A room whose worker died is torn down, so presence stops reporting its participants as being in a call.
  - `produce`, `consume` and `setSelfState` no longer conjure a participant from a frame naming an unknown transport, which used to announce a phantom join to the whole community.
  - Joining replays who is already in the room and what moderation applies to them, and producer frames carry `paused`.
  - Presence is claimed before the room is created, so two devices racing to create transports cannot leave one of them live in an untracked room.
  - `SFU_ICE_SERVERS` reaches clients through `transportOptions`, so configured STUN and TURN servers are used instead of silently dropped.
- Updated dependencies [321e7dc]
- Updated dependencies [38dc331]
- Updated dependencies [dc9ea5c]
- Updated dependencies [dc9ea5c]
- Updated dependencies [324a3e6]
- Updated dependencies [07d1508]
  - @colibri-social/community@2.3.0
  - @colibri-social/space-sync@0.3.0
  - @colibri-social/lexicons@2.5.0
  - @colibri-social/projections@1.3.1
  - @colibri-social/voice@0.1.1
  - @colibri-social/notifications@1.1.2

## 2.4.0

### Minor Changes

- d2c8938: Gate voice joins on the same permission as posting, and disconnect a participant whose access changes mid-call

### Patch Changes

- a9cea8f: Give a new community a random handle, so provisioning no longer fails on the PDS handle length limit
- 1c863c7: Keep a community picture, banner and message attachment after it is saved, by converting blob references between their json and lexicon forms at every boundary
- d175422: Deliver messages as soon as they are written instead of sometimes waiting for the next sweep, by no longer dropping a write notification that arrives while a sync is already running, renewing the notify registration on its own schedule, and publishing a message before its notifications are indexed
- 88810f6: Serve your own profile straight from your PDS, so a change you just saved comes back instead of the cached one
- Updated dependencies [a9cea8f]
- Updated dependencies [1c863c7]
- Updated dependencies [d175422]
- Updated dependencies [a35adfc]
- Updated dependencies [132dd5a]
- Updated dependencies [d2c8938]
  - @colibri-social/community@2.2.1
  - @colibri-social/lexicons@2.4.0
  - @colibri-social/projections@1.3.0
  - @colibri-social/space-sync@0.2.1
  - @colibri-social/space@0.2.1
  - @colibri-social/notifications@1.1.1
  - @colibri-social/blobs@0.0.4

## 2.3.1

### Patch Changes

- Updated dependencies [152a8fb]
- Updated dependencies [152a8fb]
- Updated dependencies [152a8fb]
- Updated dependencies [152a8fb]
- Updated dependencies [152a8fb]
- Updated dependencies [152a8fb]
- Updated dependencies [152a8fb]
  - @colibri-social/community@2.2.0
  - @colibri-social/space@0.2.0
  - @colibri-social/identity@0.0.1
  - @colibri-social/projections@1.2.1
  - @colibri-social/lexicons@2.3.0
  - @colibri-social/notifications@1.1.0
  - @colibri-social/space-sync@0.2.0
  - @colibri-social/blobs@0.0.3

## 2.3.0

### Minor Changes

- 22ad3fb: Announce channel, category, role, community, membership, profile and status changes to the community over the socket, and answer every voice frame a client waits on
- 22ad3fb: Keep a channel's visibility lists when projecting its record, and tell the community over the socket when a channel or category changes
- 22ad3fb: Resolve a community's handle from its DID document, and log every 5xx an XRPC route produces
- b5c5283: Answer CORS on `/xrpc`, including on error responses, and stop the catchall from shadowing the blob route
- 9c7e4d2: Serve embed images and video through the AppView again, answer handle and DID resolution for clients, deliver push notifications, honor muted channels, tell a peer when it is disconnected from a call, report errors to Sentry, and report progress while migrating
- 22ad3fb: Keep using a space credential that is still valid when nothing can mint a delegation token for it
- 912b790: Handle the typing and viewChannel frames, keep notifications quiet for the channel someone is reading, and send the notification, seen, application, moderation and community-progress events that were declared but never published
- 912b790: Report progress while migrating a legacy community, and announce a label the moment it is applied so a hidden message disappears live
- 22ad3fb: Add a `preferencesEvent` sync frame and send it to an actor's own devices when their preferences change
- 22ad3fb: Derive an actor's online state from their open event sockets, and broadcast it to the communities they belong to
- 22ad3fb: Sweep a channel space against its member list, so a member's repo is found and kept even when the authority's writer set leaves it out

### Patch Changes

- 9c7e4d2: Honor a role's per-channel overrides when checking `label.apply`, and keep every env file out of the Docker build context

## 2.2.0

### Minor Changes

- efcadc8: Make community migration work against a real legacy repo, and give it a picker
- efcadc8: Let a mute name a channel
- efcadc8: Follow profile records on Jetstream
- 0e3df75: Record every space in the `spaces` table at the moment it is created, so the sync
  engine can find it
- efcadc8: Refuse to boot on a bare-IP `did:web`
- efcadc8: Separate a peer's own mute from a moderator's

### Patch Changes

- Updated dependencies [efcadc8]
- Updated dependencies [efcadc8]
- Updated dependencies [efcadc8]
- Updated dependencies [0e3df75]
- Updated dependencies [efcadc8]
  - @colibri-social/lexicons@2.2.0
  - @colibri-social/community@2.1.0
  - @colibri-social/projections@1.2.0
  - @colibri-social/voice@0.1.0
  - @colibri-social/notifications@1.0.3

## 2.1.0

### Minor Changes

- 396e6ef: Report `software` and `flavor` from `server.describeServer` again, so a client can tell a Colibri AppView from any other host
- 396e6ef: Store a favourited GIF as the whole `embed.defs#gifView`, because an identifier cannot be turned back into one

### Patch Changes

- Updated dependencies [396e6ef]
- Updated dependencies [396e6ef]
  - @colibri-social/lexicons@2.1.0
  - @colibri-social/projections@1.1.0
  - @colibri-social/appview-db@0.2.0
  - @colibri-social/community@2.0.1
  - @colibri-social/notifications@1.0.2

## 2.0.0

### Major Changes

- 229dde3: Close the `blob.get` authorization hole without breaking browser media, also fixes the cache headers
- 229dde3: Make cross-AppView communities discoverable, and let a community bring its own DID

### Minor Changes

- a39c928: Give communities a working picture and banner write path

### Patch Changes

- Updated dependencies [a39c928]
- Updated dependencies [229dde3]
  - @colibri-social/lexicons@2.0.0
  - @colibri-social/community@2.0.0
  - @colibri-social/appview-db@0.1.0
  - @colibri-social/notifications@1.0.1
  - @colibri-social/projections@1.0.1

## 1.0.0

### Major Changes

- 49310eb: Move every Colibri schema to the `social.colibri.beta.*` namespace

### Patch Changes

- bd2a38c: Enforce `hidden` labels server-side instead of forwarding them as advice
- Updated dependencies [49310eb]
- Updated dependencies [bd2a38c]
  - @colibri-social/lexicons@1.0.0
  - @colibri-social/space@0.1.1
  - @colibri-social/space-sync@0.1.1
  - @colibri-social/projections@1.0.0
  - @colibri-social/community@1.0.0
  - @colibri-social/notifications@1.0.0
  - @colibri-social/blobs@0.0.2

## 0.1.0

### Minor Changes

- 42ec07e: Initial release

### Patch Changes

- Updated dependencies [42ec07e]
  - @colibri-social/lexicons@0.1.0
  - @colibri-social/space@0.1.0
  - @colibri-social/space-sync@0.1.0
  - @colibri-social/community@0.0.1
  - @colibri-social/notifications@0.0.1
  - @colibri-social/projections@0.0.1
  - @colibri-social/blobs@0.0.1
