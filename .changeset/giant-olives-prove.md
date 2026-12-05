---
"@colibri-social/lexicons": patch
"@colibri-social/appview-db": patch
"@colibri-social/community": patch
"@colibri-social/projections": patch
"@colibri-social/appview": patch
---

Spaces have a `handleChip` setting that picks which handle the Space header shows below its banner: the owner's handle (`owner`, the default), the Space host account's handle (`host`), or none (`none`). `community.update` sets it, and the community view returns it when it isn't `owner`
