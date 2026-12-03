---
"@colibri-social/bridge-core": patch
"@colibri-social/community": patch
"@colibri-social/appview-db": patch
"@colibri-social/lexicons": patch
"@colibri-social/projections": patch
"@colibri-social/appview": patch
---

History imports that wait for another import in the same Space now show as queued, and finished imports no longer wait in line. Progress of imports that admins replaced or unlinked is cleared, so it no longer counts as stalled. Bridges import up to 5 messages per second per Space with bursts of 250, configurable with `BRIDGE_IMPORT_RATE` and `BRIDGE_IMPORT_BURST`.
