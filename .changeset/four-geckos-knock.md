---
"@colibri-social/space": patch
"@colibri-social/community": patch
"@colibri-social/appview": patch
"@colibri-social/bridge-core": patch
"@colibri-social/bridge-discord": patch
---

History imports back off when a Space host rate limits a community. The AppView answers a host's rate limit with a 429 and a `Retry-After` header, and stops calling that host for the community until the wait passes. Bridge rate limits carry `Retry-After` too. Imports are budgeted per community at 50 messages, refilling 0.4 a second, and bridge blob uploads at 20, refilling 0.5 a second.

The bridge holds every write for a community until its `Retry-After` or `ratelimit-reset` passes. It retries rate-limited attachment and avatar uploads, so imported history keeps its files. Waits with a retry hint don't count toward a backfill's retries. A bridge runs one history import per community at a time, and three at most (`maxConcurrentBackfills`). The Discord connector logs `discord.rateLimited` when Discord holds a request.
