---
"@colibri-social/appview": patch
"@colibri-social/appview-db": patch
"@colibri-social/lexicons": patch
"@colibri-social/projections": patch
---

Messages and reactions now have rate limits per channel, per Space and across the network, over 1 second, 10 seconds, 30 seconds, 1 minute and 1 hour. A record over a limit isn't shown to anyone. Sending through the AppView answers `RateLimitExceeded` with a `retry-after` header, and the author's own connections get a `rateLimited` frame for a record written straight to their PDS. Clients get the limit table in a `rateLimits` frame on connect and from `social.colibri.beta.server.getRateLimits`.
