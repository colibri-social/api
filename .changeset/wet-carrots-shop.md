---
"@colibri-social/appview": patch
"@colibri-social/community": patch
---

`social.colibri.beta.channel.create` now indexes the new channel before it responds, so opening the channel right away no longer fails with `ChannelNotFound` while space sync catches up.
