---
"@colibri-social/bridge-core": patch
"@colibri-social/bridge": patch
"@colibri-social/community": patch
"@colibri-social/appview": patch
---

Bridges catch up after the AppView was unavailable. Events from the other service are saved and sent in order once it is back, and messages, edits, deletions, reactions and threads missed on Colibri are relayed after a reconnect, up to 24 hours back. Sending the same bridged message twice no longer creates a duplicate
