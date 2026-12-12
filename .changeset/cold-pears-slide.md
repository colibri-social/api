---
"@colibri-social/community": patch
"@colibri-social/appview": patch
---

Creating a private channel or category always keeps it visible to you. When the audience you pick leaves you out, your account is added to it. Changing a channel's or category's overrides, or moving a channel into another category, fails with `SelfLockout` when it would hide the channel from you.

Permission overrides now combine the way Discord's do. Within a channel or category, the default role's override applies first, then the other roles' overrides together, where any role's Allow beats any role's Deny, then your member override. A higher role's Deny no longer hides a lower role's Allow.
