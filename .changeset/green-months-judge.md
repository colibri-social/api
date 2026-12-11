---
"@colibri-social/admin": patch
"@colibri-social/appview": patch
"@colibri-social/community": patch
"@colibri-social/appview-db": patch
"@colibri-social/lexicons": patch
"@colibri-social/notifications": patch
"@colibri-social/projections": patch
"@colibri-social/space": patch
---

Messages read in the order their Space's host received them. A reply always sits below the message it answers, even when the sender's clock runs behind. Moved messages show up at the bottom of the channel they were moved to and return to their old position when moved back. Replies to a moved message show the message they answer. The Space's host records each message's position in the Space, so another AppView rebuilds the same order. Message views carry the position as `placement`, and read cursors and unread counts follow it.
