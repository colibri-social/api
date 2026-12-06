---
"@colibri-social/appview": patch
"@colibri-social/community": patch
---

`social.colibri.beta.bridge.replaceAvatar` now only reads the messages of the remote user whose avatar changed, and writes up to 50 of them per channel in one `applyWrites` call. Messages from the same Space no longer wait behind the rewrite.
