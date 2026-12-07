---
"@colibri-social/lexicons": patch
"@colibri-social/appview-db": patch
"@colibri-social/community": patch
"@colibri-social/bridge-core": patch
"@colibri-social/bridge-discord": patch
"@colibri-social/appview": patch
---

Bridges report which rooms they lack permissions in, and why a history import failed when the bridge can't see a room or read its earlier messages. The Discord bridge checks the View Channel and Read Message History permissions before importing, refreshes its room list when a role changes, and resumes the import once the permissions are fixed.
