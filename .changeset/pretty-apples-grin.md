---
"@colibri-social/appview": patch
"@colibri-social/community": patch
"@colibri-social/lexicons": patch
"@colibri-social/projections": patch
---

Adds an Administrator role permission. Members with it can do everything the Owner role can except delete the Space, transfer ownership or change its hosting, and channel permissions never hide a channel from them or stop them posting. They still can't change roles at or above their own.

Adds an "Attach files" permission, granted to every Space's default role. A channel can turn it off for a role or member, and the AppView then drops messages carrying files, including forwarded ones, from anyone who lacks it there.

Editing a role now also needs the role to sit below your own highest role, so moving a role from above you to below you is refused.
