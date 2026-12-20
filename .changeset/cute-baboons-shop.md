---
"@colibri-social/appview": patch
"@colibri-social/blobs": patch
---

A burst of image requests, such as opening a Space full of avatars and animated emoji, no longer slows down every other request on the node. A node resizes at most two images at a time and has more background threads for lookups and database connections.
