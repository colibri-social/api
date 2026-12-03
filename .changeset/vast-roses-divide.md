---
"@colibri-social/appview": patch
---

Restarts no longer wait on clients that miss the drain notice. A draining node turns away new event sockets and closes the remaining ones a minute after the notice, so clients reconnect to another node. The log lists the origin and user agent of every socket that had to be closed.
