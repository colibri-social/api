---
"@colibri-social/appview-db": patch
"@colibri-social/notifications": patch
"@colibri-social/community": patch
---

Editing a message no longer pings anyone it already notified. Each recipient gets at most one ping per message, including edits written straight to the PDS without `updatedAt`, mentions of someone who was watching the channel when the message arrived, and edits made after the original notification was pruned.
