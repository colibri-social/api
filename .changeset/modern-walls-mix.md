---
"@colibri-social/appview": patch
"@colibri-social/identity": patch
---

Requests no longer wait on the PLC directory to refresh an hour-old identity, and keep working with the last known identity while the directory is unreachable.
