---
"@colibri-social/bridge-core": patch
---

Retry failed history imports on a timer, wait 15 minutes after the first failure and up to 6 hours after repeated ones, imports interrupted by a bridge shutdown stay resumable and no longer show as failed
