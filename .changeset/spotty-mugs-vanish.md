---
"@colibri-social/blobs": patch
"@colibri-social/appview": patch
---

Keeps original images and files of any size on disk after the first request, so nodes stop fetching them from the author's server again once they leave the memory cache. They count toward `BLOB_DISK_ORIGINAL_MAX_BYTES`. Custom emoji used as role icons are now served as small previews
