---
"@colibri-social/bridge-core": patch
"@colibri-social/bridge-discord": patch
"@colibri-social/bridge": patch
"@colibri-social/appview": patch
"@colibri-social/appview-db": patch
"@colibri-social/community": patch
"@colibri-social/lexicons": patch
---

Improves bridge import tier handling so small Discord servers still get longer history imports. In `@colibri-social/bridge-core`, `historyHorizon` replaces the connector's `countHistory`, and `HistoryCapOptions` takes `tiers` and `memberDays` instead of `days`.
