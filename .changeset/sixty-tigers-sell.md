---
"@colibri-social/appview": patch
---

`notification.updateSeenForMessage` marks a ping seen even when its channel or thread has been deleted or the caller can no longer read it. It used to answer 400 `ChannelNotFound`, and clients kept retrying.
