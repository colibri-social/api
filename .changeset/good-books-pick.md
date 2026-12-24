---
"@colibri-social/appview": patch
---

Limits the WAL that the primary keeps for an offline replica to 32 GB, so its disk no longer fills up. A replica past the limit can be copied again after its data folder is emptied
