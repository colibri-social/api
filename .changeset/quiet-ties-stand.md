---
"@colibri-social/appview": patch
"@colibri-social/appview-db": patch
"@colibri-social/community": patch
"@colibri-social/lexicons": patch
"@colibri-social/projections": patch
---

Thread messages synced before their channel record are projected once the channel record arrives. Threads record when they were locked in a new `lockedAt` field, and a resync keeps member messages dated before it.
