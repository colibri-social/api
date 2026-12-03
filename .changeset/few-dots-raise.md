---
"@colibri-social/appview": patch
---

Add `deploy/traefik/pds-edge.yml`, a Traefik route on the main node that serves `api.colibri.social` from the local AppView and falls back to the failover node, so a PDS on the same host that maps `api.colibri.social` to the node's public IP skips the Cloudflare round trip on every message send
