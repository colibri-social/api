---
"@colibri-social/appview": patch
"@colibri-social/bridge-core": patch
"@colibri-social/bridge-discord": patch
"@colibri-social/community": patch
---

Bridges handle a few failures without raising alerts:

- Deleting a message on the other service no longer fails when the Colibri copy is already gone, or when the message came in through another bridge.
- Avatar changes for one author are sent once, with the newest picture. The bridge uploads the picture again if the Space's host lost it, and retries when the AppView answers with a server error. AppView nodes give the main node more time to finish an avatar change.
- A history import that loses access to a room halfway reports which permission is missing, and the import alert ignores missing permissions.
- The stalled import count leaves out imports an admin requested again or whose link was removed.
