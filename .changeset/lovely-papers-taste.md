---
"@colibri-social/appview": patch
---

Sub nodes no longer go deaf to live events after a network drop to the main node. The event bus connections use TCP keepalive and a 5 s query timeout, and the listener sends itself a probe every 15 s. A probe that fails or a listener that hears nothing for 45 s reconnects it. A publish that times out replaces the publisher connection. There are new metrics for this as well.

The cluster dashboard gets 4 bus panels, and Grafana now also alerts on a stale listener, slow delivery, a backed-up queue and repeated reconnects.
