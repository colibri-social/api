---
"@colibri-social/appview": patch
"@colibri-social/community": patch
---

Turning off "View channels" on a Space's default role now hides every channel from members who have no other way in. Spaces created or adopted since the last AppView restart gave every member read and post access regardless of the default role, and a restart re-granted the default permissions an admin had removed.
