---
"@colibri-social/lexicons": patch
"@colibri-social/appview": patch
"@colibri-social/appview-db": patch
"@colibri-social/projections": patch
---

Adds `emojiPackOrder` to the `social.colibri.beta.actor.settings` record, `putSettings` and the preferences view. It holds the user's own and followed emoji packs in their preferred order, as pack URIs. It defaults to an empty list.
