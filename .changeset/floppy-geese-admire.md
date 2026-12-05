---
"@colibri-social/appview": patch
---

A node that isn't main passes a client's write hint to the main node, then syncs the write itself 10 seconds later as a fallback. That sync publishes nothing once main has picked up the write.
