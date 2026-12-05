---
"@colibri-social/lexicons": patch
"@colibri-social/appview": patch
"@colibri-social/appview-db": patch
"@colibri-social/projections": patch
---

Adds `doubleTapReactionCustomEmoji` to `social.colibri.beta.actor.defs#controls`, an AT URI for the custom emoji a double tap reacts with. The AppView stores it with the rest of a user's client preferences and returns it from `getPreferences`.
