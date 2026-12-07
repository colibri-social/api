---
"@colibri-social/lexicons": patch
"@colibri-social/appview": patch
---

A profile record can mark its account as a bot. `social.colibri.beta.actor.profile` takes a `labels` field with `com.atproto.label.defs#selfLabels`, and the AppView sets `isBot` in profile views when it holds the value `bot`. The lexicons package now includes `com.atproto.label.defs`, vendored from the pinned atproto commit.
