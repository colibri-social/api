---
"@colibri-social/appview": patch
---

A node only stops taking new connections after its event loop stays slow for 15 seconds, and ignores slow starts in its first minute, so a short hiccup no longer moves people to another node.
