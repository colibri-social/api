---
"@colibri-social/appview": patch
"@colibri-social/appview-db": patch
---

Nodes report how many database connections each pool holds and how many requests wait for one, as `colibri_db_pool_clients`.

Slow request traces in Sentry show the database queries and outgoing HTTP calls inside them.
