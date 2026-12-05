---
"@colibri-social/lexicons": patch
"@colibri-social/space": patch
"@colibri-social/community": patch
"@colibri-social/appview-db": patch
"@colibri-social/appview": patch
---

Owners of a Space hosted on their own PDS can give the AppView that server's rate limit bypass key (`PDS_RATE_LIMIT_BYPASS_KEY`). The AppView checks the key against the server before it stores it, then sends it only to that server and only on calls for that Space. Bridges, history imports and sync for the Space then skip the server's rate limits. History imports for these Spaces run at up to 25 messages per second with bursts of 1,000, configurable with `BRIDGE_IMPORT_RATE_WITH_KEY` and `BRIDGE_IMPORT_BURST_WITH_KEY`. When the server stops accepting the key, the AppView marks it as stopped working and stops sending it. Hosting details show the key's state without revealing the key.
