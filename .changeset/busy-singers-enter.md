---
"@colibri-social/appview": patch
"@colibri-social/space-sync": patch
---

Messages no longer show up late after the main node changes. A node that isn't main now passes a client's write hint on to the main node, and a node giving up main hands its waiting writes to the next one. A node that becomes main syncs any writes still waiting from the last 15 minutes right away.
