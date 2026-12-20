---
"@colibri-social/appview": patch
"@colibri-social/appview-db": patch
"@colibri-social/projections": patch
"@colibri-social/community": patch
---

Read positions are stored per Space. Two Spaces with channels or threads that share a key, such as a legacy community migrated twice, no longer share one read position, and deleting one of them no longer clears the other's.
