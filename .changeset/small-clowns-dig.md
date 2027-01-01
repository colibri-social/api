---
"@colibri-social/appview": patch
---

Postgres now runs with JIT compilation off by default, which speeds up loading the newest messages in large channel and thread lists. The rollout restarts Postgres once on each node
