---
"@colibri-social/bridge-core": patch
"@colibri-social/bridge-discord": patch
---

Bridged messages from an author whose avatar is larger than 1 MB now post and import without the avatar. The Discord connector requests animated avatars as static images, so they stay under the limit. An oversized avatar used to fail every message from that author and stop a history import at the same batch on every retry
