---
"@colibri-social/appview": patch
---

A node keeps delivering live events from other nodes when one event takes too long to process. Events that take over a second to process are logged with their kind, so the cause of a stall shows up in the logs.

An overloaded node now hands its traffic to the other nodes. While its event loop lags or its live events from other nodes stop moving, its health check answers 503 so Cloudflare routes requests elsewhere, and it asks connected clients to move their live connection to another node. It takes new connections again once it recovers. The Cloudflare health check also notices a failing node faster.
