# @colibri-social/notifications

## 1.13.29

### Patch Changes

- f2365bf: Removes a ping from the inbox, the unread count and the app badge once its message is deleted

## 1.13.28

### Patch Changes

- 62eb5f2: Fixes an error when a device registers for push notifications twice at the same moment
- Updated dependencies [71830b3]
- Updated dependencies [8b71faf]
- Updated dependencies [87899ad]
  - @colibri-social/appview-db@0.29.14
  - @colibri-social/projections@1.19.21
  - @colibri-social/space@0.13.9

## 1.13.27

### Patch Changes

- Updated dependencies [a59f424]
  - @colibri-social/lexicons@2.53.2
  - @colibri-social/projections@1.19.20

## 1.13.26

### Patch Changes

- Updated dependencies [48024db]
- Updated dependencies [c1fa335]
  - @colibri-social/space@0.13.8
  - @colibri-social/projections@1.19.19

## 1.13.25

### Patch Changes

- 4af5fc5: Mentioning or replying to someone in a thread keeps them added, and moving a thread keeps its bridge link and removes it for people who can't read the new channel
- 0e1083f: Fix channels and threads staying unread after you mark them as read without opening them, or from a notification. Return the unread status of every channel in Spaces with more than 50 channels
- Updated dependencies [f8fda3c]
- Updated dependencies [4af5fc5]
- Updated dependencies [0e1083f]
  - @colibri-social/lexicons@2.53.1
  - @colibri-social/appview-db@0.29.13
  - @colibri-social/projections@1.19.18

## 1.13.24

### Patch Changes

- 425f7d8: Fix notifications failing or going missing in large communities
- 1b35d57: Update dependencies to their latest minor and patch versions
- 1f09efd: Speed up notifications for messages in large communities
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

## 1.13.23

### Patch Changes

- 5dfdb66: Batch notification label and move lookups per Space, cache legacy repo reads for 5 minutes, one query for migration jobs
- ca87cf6: Less DB reads for notifications, properly handle missing files
- 2c0f768: Cache moved message lookups per Space, cleared on every node when a label lands, label changes no longer revalidate ws and voice connections
- Updated dependencies [5dfdb66]
- Updated dependencies [ca87cf6]
- Updated dependencies [2c0f768]
- Updated dependencies [7273ac8]
  - @colibri-social/projections@1.19.16

## 1.13.22

### Patch Changes

- a311513: Keeps Space permissions, channels and categories in memory and refreshes them as soon as they change
- Updated dependencies [a311513]
- Updated dependencies [1595430]
  - @colibri-social/projections@1.19.15
  - @colibri-social/appview-db@0.29.11

## 1.13.21

### Patch Changes

- Updated dependencies [ebbe365]
- Updated dependencies [ebbe365]
- Updated dependencies [d99a6c3]
  - @colibri-social/appview-db@0.29.10
  - @colibri-social/projections@1.19.14

## 1.13.20

### Patch Changes

- Updated dependencies [a67087c]
- Updated dependencies [8b7ff3e]
- Updated dependencies [d9d9092]
  - @colibri-social/lexicons@2.52.1
  - @colibri-social/appview-db@0.29.9
  - @colibri-social/projections@1.19.13

## 1.13.19

### Patch Changes

- 8e0db2a: A notification for a message that a moderator moved now names the channel or thread the message moved to. Opening it goes to the message in its new place.
- 350e223: Messages read in the order their Space's host received them. A reply always sits below the message it answers, even when the sender's clock runs behind. Moved messages show up at the bottom of the channel they were moved to and return to their old position when moved back. Replies to a moved message show the message they answer. The Space's host records each message's position in the Space, so another AppView rebuilds the same order. Message views carry the position as `placement`, and read cursors and unread counts follow it.
- e71d390: Marking a notification seen with `updateSeenForMessage` sends a read push to your devices with the new badge count. The iOS app badge no longer stays after you read a reply.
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

## 1.13.18

### Patch Changes

- 6802b49: When someone moves your message into a thread, you follow that thread and get its notifications, unless you left it earlier.
- Updated dependencies [5fb04b5]
- Updated dependencies [83867dc]
- Updated dependencies [52cc241]
- Updated dependencies [6802b49]
  - @colibri-social/appview-db@0.29.7
  - @colibri-social/lexicons@2.51.5
  - @colibri-social/projections@1.19.11

## 1.13.17

### Patch Changes

- Updated dependencies [0ba58a2]
  - @colibri-social/lexicons@2.51.4
  - @colibri-social/projections@1.19.10

## 1.13.16

### Patch Changes

- Updated dependencies [b33f63d]
  - @colibri-social/lexicons@2.51.3
  - @colibri-social/projections@1.19.9

## 1.13.15

### Patch Changes

- 6027aee: Editing a message no longer pings anyone it already notified. Each recipient gets at most one ping per message, including edits written straight to the PDS without `updatedAt`, mentions of someone who was watching the channel when the message arrived, and edits made after the original notification was pruned.
- Updated dependencies [6027aee]
  - @colibri-social/appview-db@0.29.6
  - @colibri-social/projections@1.19.8

## 1.13.14

### Patch Changes

- Updated dependencies [01376c9]
- Updated dependencies [8cc63ef]
- Updated dependencies [54ea518]
  - @colibri-social/lexicons@2.51.2
  - @colibri-social/appview-db@0.29.5
  - @colibri-social/projections@1.19.7

## 1.13.13

### Patch Changes

- Updated dependencies [ed7cf53]
  - @colibri-social/lexicons@2.51.1
  - @colibri-social/projections@1.19.6

## 1.13.12

### Patch Changes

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

## 1.13.11

### Patch Changes

- eae0f34: New accounts get notifications for mentions and replies only. People who already have a notification setting keep it.
- Updated dependencies [eae0f34]
  - @colibri-social/appview-db@0.29.3
  - @colibri-social/projections@1.19.4

## 1.13.10

### Patch Changes

- Updated dependencies [9e0e919]
- Updated dependencies [7f4ae67]
- Updated dependencies [24912ae]
- Updated dependencies [4d12185]
  - @colibri-social/lexicons@2.50.1
  - @colibri-social/space@0.13.4
  - @colibri-social/projections@1.19.3

## 1.13.9

### Patch Changes

- Updated dependencies [0a78188]
  - @colibri-social/lexicons@2.50.0
  - @colibri-social/appview-db@0.29.2
  - @colibri-social/projections@1.19.2

## 1.13.8

### Patch Changes

- Updated dependencies [b1d071c]
- Updated dependencies [816acef]
- Updated dependencies [8a75c8c]
- Updated dependencies [489f892]
  - @colibri-social/appview-db@0.29.1
  - @colibri-social/lexicons@2.49.0
  - @colibri-social/space@0.13.3
  - @colibri-social/projections@1.19.1

## 1.13.7

### Patch Changes

- Updated dependencies [5537578]
- Updated dependencies [c379be5]
- Updated dependencies [1f14c06]
- Updated dependencies [f0b4a91]
- Updated dependencies [3ebf0f6]
  - @colibri-social/lexicons@2.48.0
  - @colibri-social/projections@1.19.0
  - @colibri-social/space@0.13.2
  - @colibri-social/appview-db@0.29.0

## 1.13.6

### Patch Changes

- Updated dependencies [96fab4c]
  - @colibri-social/appview-db@0.28.2
  - @colibri-social/projections@1.18.6

## 1.13.5

### Patch Changes

- Updated dependencies [6a4e033]
- Updated dependencies [b2a3f60]
  - @colibri-social/lexicons@2.47.1
  - @colibri-social/projections@1.18.5

## 1.13.4

### Patch Changes

- Updated dependencies [6b0ddca]
  - @colibri-social/lexicons@2.47.0
  - @colibri-social/projections@1.18.4

## 1.13.3

### Patch Changes

- Updated dependencies [f309abb]
  - @colibri-social/space@0.13.1
  - @colibri-social/projections@1.18.3

## 1.13.2

### Patch Changes

- Updated dependencies [db99a15]
  - @colibri-social/appview-db@0.28.1
  - @colibri-social/projections@1.18.2

## 1.13.1

### Patch Changes

- Updated dependencies [5e5d3b2]
  - @colibri-social/lexicons@2.46.1
  - @colibri-social/projections@1.18.1

## 1.13.0

### Minor Changes

- e1d726f: Keeps notifications on other AppViews in step with the managing AppView:
  
  - When a message is deleted or hidden, the managing AppView sends `federation.retract` to the other AppViews of everyone it notified. The receiving AppView drops that notification, updates the user's badge on their sockets and clears the pushed banner. It only drops notifications the calling AppView delivered.
  - When a user's read covers notifications the managing AppView sent elsewhere, it sends `federation.deliverRead` and marks its own copies seen, so the next read doesn't send it again. The receiving AppView clears the matching pushed banners.
  - The managing AppView now keeps plain message notifications for users of other AppViews, even without a push device on it, so retractions and reads can find them. `NotificationDeps` has a new optional `usesOtherAppviews` check for this.
- 8e55a30: Delivers notifications to the other AppViews a user declared:
  
  - When a message notifies someone, the managing AppView queues a `federation.deliverNotification` call for each AppView in the recipient's `actor.appview` record other than itself. The call carries the rendered notification plus the Space and channel names for the push banner. `deliverNotification` has new optional `spaceName` and `channelName` inputs.
  - The main node sends queued deliveries right away and checks the queue every 15 seconds. A failed delivery is tried again after 30 seconds, 2, 10 and 30 minutes, then hourly. Deliveries still undelivered after 24 hours are dropped, as are deliveries the other AppView refuses for good. They live in the new `federation_deliveries` table, added by migration 0050.
  - The receiving AppView accepts a delivery when the caller manages the notification's Space and the recipient declared the receiving AppView. Blocked peers and the per-peer rate limit apply. It stores the notification with its view, sends it to the user's sockets, counts it toward the badge and pushes it. A repeated delivery for the same message is ignored.
  - `listNotifications` serves a delivered notification from its stored view.

### Patch Changes

- 6996adc: Forward requests about a community another AppView manages to that AppView, acting for the signed-in user, and relay its answer. A request that was already forwarded is never forwarded again: it gets `NotManagingApp` with the current managing AppView, and the forwarding AppView looks the community up again and retries once. With `FEDERATION_ENABLED=false` such requests get `FederationDisabled`. An AppView that doesn't answer gives `UpstreamFailure`
- 858fcd1: Tighten federation between AppViews:
  
  - `deliverNotification`, `deliverRead` and `retract` answer `NotJoined` when the recipient has no `remote_spaces` row for the community, and `deliverNotification` refuses a channel or thread outside the notification's community. A failed host or declaration lookup answers `UpstreamFailure` with a 502.
  - A delivered notification is dropped when the recipient blocked its author or muted the author, community, channel or thread. Listing delivered notifications applies the recipient's blocks.
  - A `colibri-acting-for` request is only accepted on forwarded methods and `polyfill.beginMigration`. Other methods answer `ActingForNotAllowed`.
  - Forwards and deliveries refuse endpoints on private, loopback, link-local or unique-local addresses outside development and test. An oversized or interrupted answer counts as unreachable and the router answers 502.
  - With `FEDERATION_ENABLED=false`, the router decides from the local `communities` table alone. Personal spaces never trigger a host lookup.
  - Deliveries retry `NotDeclared` and `NotJoined`, and each queued row is claimed before it's sent, so two runners never send the same row. A failed declared AppViews lookup is cached as empty for a minute.
  - Checks against this AppView's DID accept every alias in `APPVIEW_DID_ALIASES`.
  - Migration 0051 removes duplicate notifications, keeping the earliest, and adds a unique index on `notifications (recipient, space, message_author, message_rkey)`. Inserts into `notifications` ignore conflicts.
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

## 1.12.13

### Patch Changes

- Updated dependencies [dae5858]
  - @colibri-social/appview-db@0.27.1
  - @colibri-social/projections@1.17.6

## 1.12.12

### Patch Changes

- 9c7454c: Store plain message notifications only for members with a push device, and prune them after 7 days. Editing a message no longer re-notifies the plain message audience.

## 1.12.11

### Patch Changes

- Updated dependencies [5cb9f7b]
  - @colibri-social/appview-db@0.27.0
  - @colibri-social/projections@1.17.5

## 1.12.10

### Patch Changes

- dbd18da: Move to the `0.0.0-spaces-alpha-20261124235736` atproto packages, which address spaces as `at:space/{did}/{type}/{skey}`, drop the `legacySpaceUris` feature and `LEGACY_SPACE_URIS`, rewrite stored `at://{did}/space/...` URIs to the new form, and keep indexing records that still embed the old form
- Updated dependencies [dbd18da]
  - @colibri-social/appview-db@0.26.1
  - @colibri-social/lexicons@2.45.0
  - @colibri-social/projections@1.17.4
  - @colibri-social/space@0.12.1

## 1.12.9

### Patch Changes

- Updated dependencies [c8bfd4b]
  - @colibri-social/lexicons@2.44.0
  - @colibri-social/projections@1.17.3

## 1.12.8

### Patch Changes

- Updated dependencies [ff95f38]
  - @colibri-social/lexicons@2.43.0
  - @colibri-social/projections@1.17.2

## 1.12.7

### Patch Changes

- Updated dependencies [6cd05d3]
- Updated dependencies [1a985c7]
  - @colibri-social/lexicons@2.42.0
  - @colibri-social/projections@1.17.1

## 1.12.6

### Patch Changes

- 9e7d1d7: Message pushes carry a `conversationName` such as `general, Protocol Nerds` or `Launch plans, Protocol Nerds`. It names the channel or thread and the Space without the kind label or symbols, so assistants such as Siri and Android Auto can read it aloud as the conversation name. `subtitle` is unchanged.

## 1.12.5

### Patch Changes

- Updated dependencies [0d28440]
  - @colibri-social/lexicons@2.41.0
  - @colibri-social/appview-db@0.26.0
  - @colibri-social/projections@1.17.0

## 1.12.4

### Patch Changes

- Updated dependencies [6cf84e8]
  - @colibri-social/lexicons@2.40.0
  - @colibri-social/appview-db@0.25.2
  - @colibri-social/projections@1.16.4

## 1.12.3

### Patch Changes

- Updated dependencies [38bbf47]
  - @colibri-social/lexicons@2.39.2
  - @colibri-social/projections@1.16.3

## 1.12.2

### Patch Changes

- Updated dependencies [bb5fbb6]
  - @colibri-social/lexicons@2.39.1
  - @colibri-social/projections@1.16.2

## 1.12.1

### Patch Changes

- Updated dependencies [c35ee92]
  - @colibri-social/appview-db@0.25.1
  - @colibri-social/projections@1.16.1

## 1.12.0

### Minor Changes

- 5c167dc: Remove a message's notifications when it is deleted, stop counting pings for deleted messages, and let clients mark a deleted message's ping as seen

## 1.11.1

### Patch Changes

- Updated dependencies [919ce39]
- Updated dependencies [e7543ed]
- Updated dependencies [61e8260]
- Updated dependencies [61e8260]
- Updated dependencies [6c5818a]
  - @colibri-social/appview-db@0.25.0
  - @colibri-social/lexicons@2.39.0
  - @colibri-social/projections@1.16.0

## 1.11.0

### Minor Changes

- a43636b: Prunes notifications every hour on the main node, deleting seen notifications after 30 days and every notification after 90 days

### Patch Changes

- Updated dependencies [bc5e956]
- Updated dependencies [c9104d3]
- Updated dependencies [3b3b2b7]
- Updated dependencies [4bcbcf0]
- Updated dependencies [4bcbcf0]
  - @colibri-social/appview-db@0.24.0
  - @colibri-social/lexicons@2.38.0
  - @colibri-social/space@0.12.0
  - @colibri-social/projections@1.15.4

## 1.10.1

### Patch Changes

- Updated dependencies [7447c85]
  - @colibri-social/appview-db@0.23.1
  - @colibri-social/projections@1.15.3

## 1.10.0

### Minor Changes

- 75c544f: Share live events, authorization changes and presence across AppView nodes.
  
  - Every announcement goes through an event bus. On SQLite it stays in memory. On Postgres it uses `LISTEN/NOTIFY` on the primary, in publish order, and payloads over the notify limit travel through `event_payloads`, which the main node clears after 10 minutes.
  - Per-viewer frames travel as recipes. A message carries its rendered view and each node signs it for its own viewers. A thread event names the thread, and each node renders it with the viewer's permissions after its replica has caught up to the publisher's WAL position (up to 2 seconds).
  - `Announcer` drops `toCommunityViewers` and closure frames for `message`, `thread` and `toTopics`. `toBridges` takes a frame.
  - Authorization changes reach every node, so a socket on any node loses a channel it may no longer read.
  - Presence counts sockets on every node. A user stays online while any node holds a fresh socket for them, and the main node sets users offline once no node has one.
  - Each process claims a unique notification clock ID through a Postgres advisory lock, so two writers never mint the same notification ID. `@colibri-social/notifications` exports `setClockId` and `CLOCK_IDS`.
  - `Database.waitForReplay()` waits for a read replica to reach a WAL position. `TestDatabase` exposes its `url`.

### Patch Changes

- Updated dependencies [aadf535]
- Updated dependencies [75c544f]
- Updated dependencies [1205701]
- Updated dependencies [573ec8e]
- Updated dependencies [070ae7a]
- Updated dependencies [43899d5]
  - @colibri-social/appview-db@0.23.0
  - @colibri-social/projections@1.15.2

## 1.9.1

### Patch Changes

- Updated dependencies [aea9292]
- Updated dependencies [19be678]
  - @colibri-social/lexicons@2.37.0
  - @colibri-social/appview-db@0.22.0
  - @colibri-social/space@0.11.1
  - @colibri-social/projections@1.15.1

## 1.9.0

### Minor Changes

- d52006b: Add private user blocks. The `social.colibri.beta.actor.block` record lives in the personal preferences space, one record per blocked DID, and `social.colibri.beta.actor.putBlocks` pushes the whole list to the AppView. `defs#preferences` gains `blocks`, so `getPreferences` and the live preferences event carry it. A blocked author's messages produce no notification or push for the blocker, a ping from them no longer brings the blocker back into a thread they left, and their existing notifications leave the blocker's inbox, unread count and badge. The new `blocks` table is added by migration 0033 and is purged on account deletion.
- e3aa164: Hold back push notifications while the recipient is active on another device. Clients send the new `activity` sync frame while they are visible and focused, and each one keeps the account active for 5 minutes. Notification rows still land, so unread and mention badges keep counting. A message in a channel that any of the account's devices has open skips both the row and the push.
  
  Track the channel in view and the activity per connection in the new `presence_connections` table, so one device no longer overwrites another's view. Connections refresh their row every 30 seconds, and rows older than 2 minutes are ignored and swept at startup, which clears views left behind by a restart. The `viewing_channel` column on `user_presence` is dropped.
  
  Voice channel messages and edits no longer push to anyone, since the only people they reached were the call's participants. The notification rows stay.

### Patch Changes

- Updated dependencies [d52006b]
- Updated dependencies [9d42e5c]
- Updated dependencies [e3aa164]
- Updated dependencies [e3aa164]
  - @colibri-social/lexicons@2.36.0
  - @colibri-social/appview-db@0.21.0
  - @colibri-social/projections@1.15.0
  - @colibri-social/space@0.11.0

## 1.8.13

### Patch Changes

- Updated dependencies [7480051]
- Updated dependencies [a6eb9be]
- Updated dependencies [b3f77f4]
  - @colibri-social/lexicons@2.35.0
  - @colibri-social/space@0.10.0
  - @colibri-social/projections@1.14.2

## 1.8.12

### Patch Changes

- Updated dependencies [4ab879d]
- Updated dependencies [f583cda]
  - @colibri-social/projections@1.14.1
  - @colibri-social/lexicons@2.34.0
  - @colibri-social/appview-db@0.20.1

## 1.8.11

### Patch Changes

- ea8de44: Show the first image of a message in Android and iOS notifications, and describe a message that only carries attachments, such as "Sent a photo", in every push.
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
- Updated dependencies [ea8de44]
  - @colibri-social/projections@1.14.0
  - @colibri-social/appview-db@0.20.0
  - @colibri-social/lexicons@2.33.0

## 1.8.10

### Patch Changes

- 7097dbf: Let `social.colibri.beta.actor.putMutes` carry an optional `leftThreads` list next to `mutes`, which is now optional too. Each list a request carries replaces the stored copy, and a list it leaves out stays as it is. `getPreferences` returns the list as `leftThreads`. A user who left a thread gets no plain message notifications for it and drops out of its member list unless they follow it. A mention or a reply in the thread brings them back and removes the entry. The new `left_threads` table holds the list.
- Updated dependencies [3116a04]
- Updated dependencies [a3a2f09]
- Updated dependencies [7097dbf]
- Updated dependencies [7097dbf]
- Updated dependencies [73d1143]
  - @colibri-social/appview-db@0.19.0
  - @colibri-social/projections@1.13.6
  - @colibri-social/lexicons@2.32.0
  - @colibri-social/space@0.9.0

## 1.8.9

### Patch Changes

- Updated dependencies [dd7a07e]
  - @colibri-social/lexicons@2.31.0
  - @colibri-social/projections@1.13.5

## 1.8.8

### Patch Changes

- Updated dependencies [aea592c]
- Updated dependencies [0b325da]
  - @colibri-social/lexicons@2.30.0
  - @colibri-social/projections@1.13.4
  - @colibri-social/appview-db@0.18.1
  - @colibri-social/space@0.8.0

## 1.8.7

### Patch Changes

- Updated dependencies [817469f]
- Updated dependencies [817469f]
- Updated dependencies [dc2a71b]
- Updated dependencies [817469f]
- Updated dependencies [dc2a71b]
  - @colibri-social/appview-db@0.18.0
  - @colibri-social/lexicons@2.29.0
  - @colibri-social/projections@1.13.3

## 1.8.6

### Patch Changes

- Updated dependencies [5fd5282]
  - @colibri-social/lexicons@2.28.0
  - @colibri-social/projections@1.13.2

## 1.8.5

### Patch Changes

- Updated dependencies [572ef3b]
  - @colibri-social/lexicons@2.27.0
  - @colibri-social/projections@1.13.1

## 1.8.4

### Patch Changes

- Updated dependencies [cb51fa0]
  - @colibri-social/lexicons@2.26.0
  - @colibri-social/appview-db@0.17.0
  - @colibri-social/projections@1.13.0

## 1.8.3

### Patch Changes

- Updated dependencies [daa5699]
  - @colibri-social/lexicons@2.25.0
  - @colibri-social/appview-db@0.16.0
  - @colibri-social/projections@1.12.2

## 1.8.2

### Patch Changes

- 8eba18b: Store messages and reactions sent in voice channel chats, only push voice chat notifications and edits to people in the call, and add the `inboxPresentation` client preference
- Updated dependencies [8eba18b]
- Updated dependencies [8eba18b]
  - @colibri-social/lexicons@2.24.0
  - @colibri-social/projections@1.12.1
  - @colibri-social/appview-db@0.15.1

## 1.8.1

### Patch Changes

- 2cb2fa1: Messages in a thread only notify the thread's followers and earlier posters. Mentions and replies still reach anyone who can read the thread.
- Updated dependencies [54abd78]
- Updated dependencies [54abd78]
  - @colibri-social/lexicons@2.23.0
  - @colibri-social/appview-db@0.15.0
  - @colibri-social/projections@1.12.0

## 1.8.0

### Minor Changes

- 384edf8: Notifications, push banners and edit pushes for bridged messages show the remote author's name and avatar instead of the community. `hydrateNotifications` takes a `NotificationAuthors` object with an optional `resolveMessageAuthor`, and `deliverMessageEdited` accepts a sender per recipient
- 384edf8: Every community has a Members role that everyone holds from the moment they join, so members can start threads. It can be edited but not deleted or taken away from anyone, it can't be mentioned, and communities and members missing it get it back automatically

### Patch Changes

- Updated dependencies [384edf8]
- Updated dependencies [384edf8]
  - @colibri-social/lexicons@2.22.0
  - @colibri-social/appview-db@0.14.0
  - @colibri-social/projections@1.11.0
  - @colibri-social/space@0.7.0

## 1.7.0

### Minor Changes

- 3e21750: `thread.listMembers` lists who belongs to a thread: the author of the anchor message, everyone who posted in it or had messages moved into it, everyone mentioned in it directly or through a role they hold, and everyone who follows it

### Patch Changes

- Updated dependencies [3e21750]
  - @colibri-social/lexicons@2.21.0
  - @colibri-social/projections@1.10.1

## 1.6.2

### Patch Changes

- Updated dependencies [d2236e7]
- Updated dependencies [d2236e7]
  - @colibri-social/lexicons@2.20.0
  - @colibri-social/appview-db@0.13.0
  - @colibri-social/projections@1.10.0

## 1.6.1

### Patch Changes

- Updated dependencies [56da297]
  - @colibri-social/lexicons@2.19.0
  - @colibri-social/appview-db@0.12.0
  - @colibri-social/space@0.6.0
  - @colibri-social/projections@1.9.4

## 1.6.0

### Minor Changes

- 25670ca: Clearing the inbox now clears it on every device, the channel list shows each channel's latest message in one request, jumping to an older message opens right at it, notifications name their thread, and the invites list updates live.
- 8e4e6c1: Adds `social.colibri.beta.notification.markReadFromNotification`, an unauthenticated procedure that marks a channel or thread read from a signed push token, and grants it in `social.colibri.beta.permissionPush`. Push payloads carry `type`, `kind`, `spaceName`, `placeName`, `subtitle`, `body`, `badge`, `readUrl` and `readToken`. APNs alerts use the author as title, the in-app subtitle, the unread badge, `ping.caf` and the `message` category. Reading a channel, deleting a message and editing a message send `read`, `delete` and `edit` background pushes to APNs and FCM devices. Set `PUSH_ACTION_SECRET` to sign the read tokens.

### Patch Changes

- Updated dependencies [bf32399]
- Updated dependencies [25670ca]
- Updated dependencies [8e4e6c1]
- Updated dependencies [bf32399]
  - @colibri-social/lexicons@2.18.0
  - @colibri-social/appview-db@0.11.0
  - @colibri-social/projections@1.9.3

## 1.5.2

### Patch Changes

- Updated dependencies [9034d25]
- Updated dependencies [9034d25]
- Updated dependencies [58b7b76]
  - @colibri-social/lexicons@2.17.0
  - @colibri-social/projections@1.9.2

## 1.5.1

### Patch Changes

- Updated dependencies [3f9768e]
  - @colibri-social/lexicons@2.16.0
  - @colibri-social/projections@1.9.1

## 1.5.0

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
  - @colibri-social/projections@1.9.0

## 1.4.1

### Patch Changes

- Updated dependencies [d698add]
- Updated dependencies [d698add]
- Updated dependencies [d698add]
  - @colibri-social/lexicons@2.14.0
  - @colibri-social/appview-db@0.9.0
  - @colibri-social/projections@1.8.0

## 1.4.0

### Minor Changes

- 8e3c854: Adds direct APNs push for iOS and macOS, configured with `APNS_KEY`, `APNS_KEY_ID` and `APNS_TEAM_ID`, and includes the sender's name and avatar in every push.

### Patch Changes

- 08eebc0: Routes pushes for thread messages to the parent channel and thread, and sends Android pushes as data-only messages so tapping one opens the right message.
- Updated dependencies [8e3c854]
- Updated dependencies [6b3d5ef]
- Updated dependencies [ef70f83]
- Updated dependencies [6b3d5ef]
  - @colibri-social/appview-db@0.8.0
  - @colibri-social/lexicons@2.13.0
  - @colibri-social/projections@1.7.0
  - @colibri-social/space@0.5.0

## 1.3.3

### Patch Changes

- Updated dependencies [326c689]
  - @colibri-social/lexicons@2.12.1
  - @colibri-social/projections@1.6.1

## 1.3.2

### Patch Changes

- Updated dependencies [6e75d20]
- Updated dependencies [c80c110]
- Updated dependencies [d8e32d1]
  - @colibri-social/appview-db@0.7.0
  - @colibri-social/lexicons@2.12.0
  - @colibri-social/projections@1.6.0
  - @colibri-social/space@0.4.0

## 1.3.1

### Patch Changes

- Updated dependencies [1ed3c64]
  - @colibri-social/lexicons@2.11.0
  - @colibri-social/appview-db@0.6.0
  - @colibri-social/space@0.3.0
  - @colibri-social/projections@1.5.1

## 1.3.0

### Minor Changes

- 4a7247d: A message can now carry a forwarded copy of another message, and the AppView serves it with its source channel or thread resolved

### Patch Changes

- Updated dependencies [4a7247d]
- Updated dependencies [b6f4239]
  - @colibri-social/lexicons@2.10.0
  - @colibri-social/appview-db@0.5.0
  - @colibri-social/projections@1.5.0

## 1.2.0

### Minor Changes

- 58aea35: Serve threads: a thread space projects to its own table, access follows the parent channel and the thread's own visibility, and the thread methods create, rename, repoint, delete and move messages between spaces. Notifications now check that the recipient may read the space, which stops a mention in a private channel or thread reaching someone outside it.

### Patch Changes

- Updated dependencies [58aea35]
- Updated dependencies [58aea35]
  - @colibri-social/lexicons@2.9.1
  - @colibri-social/appview-db@0.4.0
  - @colibri-social/projections@1.4.0

## 1.1.6

### Patch Changes

- Updated dependencies [305fd99]
  - @colibri-social/lexicons@2.9.0
  - @colibri-social/projections@1.3.5

## 1.1.5

### Patch Changes

- 64d9500: Improve actor hydration, cache handle/identity resolution, fix listMembers `cursor` and `role` parameters usage, `getUnseen` index building improvements, add `space` to `notifications_unseen_idx`
- f0d57a4: Send the routing hints the clients read on a push notification tap. The payload now carries `channelUri`, `messageUri` and, for FCM, a `social.colibri:/channel/...` deep link plus the message body, so a tap can open the right channel and focus the message instead of falling back to the app root
- Updated dependencies [64d9500]
- Updated dependencies [d7c4b6f]
  - @colibri-social/appview-db@0.3.0
  - @colibri-social/lexicons@2.8.0
  - @colibri-social/projections@1.3.4

## 1.1.4

### Patch Changes

- Updated dependencies [eebf5ef]
  - @colibri-social/lexicons@2.7.0
  - @colibri-social/appview-db@0.2.1
  - @colibri-social/projections@1.3.3

## 1.1.3

### Patch Changes

- Updated dependencies [bad9064]
  - @colibri-social/lexicons@2.6.0
  - @colibri-social/projections@1.3.2

## 1.1.2

### Patch Changes

- Updated dependencies [38dc331]
- Updated dependencies [dc9ea5c]
- Updated dependencies [07d1508]
  - @colibri-social/lexicons@2.5.0
  - @colibri-social/projections@1.3.1

## 1.1.1

### Patch Changes

- Updated dependencies [1c863c7]
- Updated dependencies [d175422]
- Updated dependencies [132dd5a]
- Updated dependencies [d2c8938]
  - @colibri-social/lexicons@2.4.0
  - @colibri-social/projections@1.3.0
  - @colibri-social/space@0.2.1

## 1.1.0

### Minor Changes

- 152a8fb: Honor a muted channel, and stay quiet for someone who is already reading the channel the message landed in

### Patch Changes

- Updated dependencies [152a8fb]
- Updated dependencies [152a8fb]
- Updated dependencies [152a8fb]
  - @colibri-social/space@0.2.0
  - @colibri-social/projections@1.2.1
  - @colibri-social/lexicons@2.3.0

## 1.0.3

### Patch Changes

- Updated dependencies [efcadc8]
- Updated dependencies [efcadc8]
- Updated dependencies [efcadc8]
- Updated dependencies [efcadc8]
  - @colibri-social/lexicons@2.2.0
  - @colibri-social/projections@1.2.0

## 1.0.2

### Patch Changes

- Updated dependencies [396e6ef]
- Updated dependencies [396e6ef]
  - @colibri-social/lexicons@2.1.0
  - @colibri-social/projections@1.1.0
  - @colibri-social/appview-db@0.2.0

## 1.0.1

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

- bd2a38c: Enforce `hidden` labels server-side instead of forwarding them as advice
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
