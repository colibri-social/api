---
"@colibri-social/appview": patch
---

The AppView logs `bridge.import.rejected` with the error code, message and calling bridge whenever it rejects a `bridge.importMessages` or `bridge.reportBackfill` call, apart from rate limits, so failed history imports from self-hosted bridges show up in the AppView logs
