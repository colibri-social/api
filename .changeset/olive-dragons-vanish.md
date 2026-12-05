---
"@colibri-social/appview": patch
"@colibri-social/lexicons": minor
---

A new Space now shows up right away on the creator's other signed-in devices. After creating a Space on Colibri, adopting an account with its password, or connecting a host through sign-in, the AppView sends the creator a `communityEvent` with `event: "create"` and the Space's view. The lexicon lists `create` as a known value of `communityEvent.event`.
