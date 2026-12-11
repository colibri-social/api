---
"@colibri-social/appview": patch
"@colibri-social/appview-db": patch
---

Sub nodes answer a write they pass on to the main node only once their read replica has replayed it, for up to 2 seconds. The next read on the same node then sees the write. A newly created Space no longer shows `CommunityNotFound` in its channel list.
