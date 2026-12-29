---
"@colibri-social/appview": patch
---

Records a CPU profile when requests stall for a second or more, and logs the slowest functions as `load.stallProfile`. Set `STALL_PROFILER=false` to turn it off. Link previews and cached profiles are no longer saved while the primary database is unreachable, so an outage doesn't fill the connection pool
