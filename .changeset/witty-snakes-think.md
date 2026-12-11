---
"@colibri-social/appview": patch
---

`FEDERATION_ENABLED=false` now only stops other AppViews from acting for their users here. Your users still join and use Spaces on other AppViews, and other AppViews still deliver those Spaces' notifications to them. `describeServer` always lists `federation`.
