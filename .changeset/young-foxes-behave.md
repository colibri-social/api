---
"@colibri-social/appview-db": patch
"@colibri-social/appview": patch
---

Creating a Space on your own account finishes faster. Cluster locks reuse pooled database connections, so each call to the account's server no longer opens two new connections to the primary database. Successful adoptions log `hostSignIn.adopted` with their duration.
