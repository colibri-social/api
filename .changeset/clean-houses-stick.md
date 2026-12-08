---
"@colibri-social/appview": patch
---

Half-finished space creations no longer block re-tries. If the space is from the same AppView, we re-do the creation of a half-finished space, if it's from somewhere else, we keep the original data. Signing in to that account a second time or reloading the sign-in page no longer breaks a setup that's still running.
