---
"@colibri-social/bridge-core": patch
"@colibri-social/bridge-discord": patch
"@colibri-social/bridge": patch
---

History imports for large Spaces cover the last 7 days at most. A Space counts as large when the remote server has more than 1,000 members, or when any linked channel has more than 10,000 messages in its requested range. The limits are configurable through the `historyCap` bridge option, and the bridge reports capped Spaces in the `colibri_bridge_backfills_capped` metric.
