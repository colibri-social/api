---
"@colibri-social/appview": patch
"@colibri-social/bridge-core": patch
"@colibri-social/community": patch
"@colibri-social/space": patch
---

A Space host that doesn't answer in time now gets a 504 `UpstreamTimeout` reply, which bridges retry. It used to get a 500. Bridged messages still post when the Space's host has lost the author's cached avatar, just without the avatar, and the bridge uploads the avatar again after a failed replacement. Removing a Space's picture or banner works when the host has lost the other image. Other writes that refer to a missing file answer 400 `BlobNotFound`. A failed profile cache write no longer fails `actor.getProfile`, and `community.listMigratable` reads legacy communities eight at a time.
