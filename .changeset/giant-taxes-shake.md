---
"@colibri-social/bridge-core": patch
---

`BridgeContext.openEmit`, `message` and `history` wait for the bridge's first configuration load before checking the target channel. When a channel is missing from the loaded configuration, they reload it once and check again before throwing, at most once every 10 seconds per channel. A connector that emits right after `start()`, or right after an admin opens a channel while a read replica still serves the old registration, no longer gets `is not an open channel`.
