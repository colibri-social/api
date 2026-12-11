---
"@colibri-social/appview": patch
---

Answers a blob the Space's host rejects as too large with a 400 `BlobTooLarge`, and a failing upstream host or OAuth server with a 502 `UpstreamFailure`. The Grafana "Bridge down" alert fires only when the bridge stops reporting itself up, and the "XRPC errors" alert counts only 500 and 503 responses, with a floor of 500 requests per 15 minutes.
