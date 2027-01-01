# @colibri-social/blobs

## 0.5.13

### Patch Changes

- 337dab5: Image previews of animated AVIF files keep their animation, and links to them report their dimensions
- Updated dependencies [8b71faf]
- Updated dependencies [87899ad]
  - @colibri-social/space@0.13.9

## 0.5.12

### Patch Changes

- 04286ef: Keeps original images and files of any size on disk after the first request, so nodes stop fetching them from the author's server again once they leave the memory cache. They count toward `BLOB_DISK_ORIGINAL_MAX_BYTES`. Custom emoji used as role icons are now served as small previews

## 0.5.11

### Patch Changes

- Updated dependencies [48024db]
  - @colibri-social/space@0.13.8

## 0.5.10

### Patch Changes

- 3476cd8: Update the AT Protocol packages from alpha builds to stable releases
- 1b35d57: Update dependencies to their latest minor and patch versions
- Updated dependencies [5802fd3]
- Updated dependencies [1c6e030]
- Updated dependencies [3476cd8]
  - @colibri-social/space@0.13.7

## 0.5.9

### Patch Changes

- 7d105f3: Drop the separate render limit in `BlobService`
- 5038c7b: Longer keep-alive for blob fetches, optional PDS_ORIGIN_HOST to reach the PDS without the CDN, blob cache source metric
- ca87cf6: Less DB reads for notifications, properly handle missing files

## 0.5.8

### Patch Changes

- 7e11cb0: A burst of image requests, such as opening a Space full of avatars and animated emoji, no longer slows down every other request on the node. A node resizes at most two images at a time and has more background threads for lookups and database connections.
- d95fe34: Unread badges load faster for people with many mentions and replies.
  
  A node's memory use stays steady through bursts of image requests and goes back down after them.

## 0.5.7

### Patch Changes

- Updated dependencies [350e223]
  - @colibri-social/space@0.13.6

## 0.5.6

### Patch Changes

- dc4504c: Removes unused dependencies and dead code
- Updated dependencies [dc4504c]
- Updated dependencies [85dcb40]
  - @colibri-social/space@0.13.5

## 0.5.5

### Patch Changes

- Updated dependencies [7f4ae67]
- Updated dependencies [24912ae]
- Updated dependencies [4d12185]
  - @colibri-social/space@0.13.4

## 0.5.4

### Patch Changes

- Updated dependencies [816acef]
- Updated dependencies [8a75c8c]
  - @colibri-social/space@0.13.3

## 0.5.3

### Patch Changes

- Updated dependencies [1f14c06]
  - @colibri-social/space@0.13.2

## 0.5.2

### Patch Changes

- Updated dependencies [f309abb]
  - @colibri-social/space@0.13.1

## 0.5.1

### Patch Changes

- Updated dependencies [fb47131]
  - @colibri-social/space@0.13.0

## 0.5.0

### Minor Changes

- 5cb9f7b: Add `colibri-admin network down` and `network up` to park and restart every node at once, and `colibri-admin db wipe` to empty the AppView data and the polyfill bucket while the network is down. The main node keeps the main role while parked and stops Jetstream and its background jobs.

## 0.4.3

### Patch Changes

- Updated dependencies [dbd18da]
  - @colibri-social/space@0.12.1

## 0.4.2

### Patch Changes

- 1154ca5: Keep blobs over 16 MB on disk after the first request, so video seeks and repeat plays no longer fetch them from the author's server again. Concurrent requests for the same blob share one download. `BLOB_DISK_ORIGINAL_MAX_BYTES` sets the budget (4 GiB by default, 0 turns it off). QuickTime movies are now served as `video/quicktime` so they play inline.

## 0.4.1

### Patch Changes

- cc530b6: Skip the PDS for blobs of polyfill-hosted authors

## 0.4.0

### Minor Changes

- 61e8260: Stores attachments for accounts whose repos the AppView hosts in an S3-compatible bucket.
  
  - `social.colibri.beta.polyfill.uploadBlob` stores up to 75 MB under the raw sha256 CID and returns a blob ref. Without a bucket it fails with `BlobStorageUnavailable`.
  - `social.colibri.beta.polyfill.getBlob` returns a blob to the account that stored it.
  - `social.colibri.beta.blob.get` serves stored blobs to other members from the bucket, with the same CID check, previews and ranges.
  - Blobs no record references within 24 hours are deleted.
  
  Set `POLYFILL_S3_BUCKET`, `POLYFILL_S3_ACCESS_KEY_ID` and `POLYFILL_S3_SECRET_ACCESS_KEY` to turn storage on. `POLYFILL_S3_ENDPOINT`, `POLYFILL_S3_REGION` and `POLYFILL_S3_FORCE_PATH_STYLE` point it at a host other than AWS.
  
  `@colibri-social/blobs` adds `S3BlobBucket`, `MemoryBlobBucket`, `blobBucketKey` and a `polyfill` option on `BlobService` that serves blobs from such a bucket before asking the author's host.

## 0.3.1

### Patch Changes

- Updated dependencies [3b3b2b7]
  - @colibri-social/space@0.12.0

## 0.3.0

### Minor Changes

- 6605f3d: Serve image attachments as smaller previews and keep rendered previews on disk.
  
  - Image attachments get a `previewUrl` with the new `timeline` variant: at most 1280 px on the long edge, WebP for still images, and animated WebP or GIF for animated ones. It's signed for the viewer like `url` and served after the same authorization check. Other files get no preview.
  - Rendered variants are kept on disk in `BLOB_DISK_CACHE_DIR` (default `./data/blob-cache`, `/data/blob-cache` in the compose stacks) up to `BLOB_DISK_CACHE_MAX_BYTES` (default 10 GB, `0` turns it off), with the least recently used ones removed first. They survive restarts. The in-memory cache stays in front, and originals still stream from the PDS.
  - Concurrent requests for the same variant share one render, and at most `BLOB_RENDER_CONCURRENCY` renders run at once (default half the CPU cores).
  - `@colibri-social/blobs` adds `DiskVariantCache`, the `timeline` variant, and the `disk` and `renderConcurrency` options on `BlobService`.
  - The main node in `docker-compose.scaled.yml` keeps its node secret in the data volume.

## 0.2.5

### Patch Changes

- 19be678: Update Spaces support to the November 5 alpha (`0.0.0-spaces-alpha-20261105160032`). STAR archives from `getRepo` use the new control-byte framing through the `@atproto/space` helpers, so the AppView needs a PDS on the same alpha. `@atproto/star` is pinned to the alpha build, because its caret range otherwise resolves to a broken `0.0.0-stage` release. The vendored atproto space lexicons move to `704b9e2a`, which adds `RepoTakendown` and `RepoDeactivated` to `getSpaceCredential` and `listRepos`. A suspended space keeps its synced data and retries, as before.
- Updated dependencies [19be678]
  - @colibri-social/space@0.11.1

## 0.2.4

### Patch Changes

- Updated dependencies [e3aa164]
  - @colibri-social/space@0.11.0

## 0.2.3

### Patch Changes

- Updated dependencies [b3f77f4]
  - @colibri-social/space@0.10.0

## 0.2.2

### Patch Changes

- Updated dependencies [7097dbf]
- Updated dependencies [73d1143]
  - @colibri-social/space@0.9.0

## 0.2.1

### Patch Changes

- Updated dependencies [0b325da]
  - @colibri-social/space@0.8.0

## 0.2.0

### Minor Changes

- 817469f: Serve Space banners as a 2:1 `spaceBanner` image variant so they fill the Space header without being cropped twice

## 0.1.0

### Minor Changes

- 384edf8: `blob.get` streams large blobs while it checks their CID, so the AppView no longer holds whole videos in memory. A CID mismatch found at the end aborts the connection. The blob cache only keeps blobs up to 16 MB, keys entries by DID, space and CID, and shares one upstream fetch between concurrent requests for the same blob. Blobs outside the media types are served as sandboxed `application/octet-stream` downloads, and missing and rejected blobs are logged with a code. `XrpcClient.stream` applies its timeout to the response headers only and aborts a body that sends nothing for `idleTimeoutMs`, 30 seconds by default

### Patch Changes

- Updated dependencies [384edf8]
  - @colibri-social/space@0.7.0

## 0.0.8

### Patch Changes

- Updated dependencies [56da297]
  - @colibri-social/space@0.6.0

## 0.0.7

### Patch Changes

- bb5a859: Serves community pictures and banners from the profile space through per-viewer signed links, and answers a missing public blob with 404.
- Updated dependencies [ef70f83]
  - @colibri-social/space@0.5.0

## 0.0.6

### Patch Changes

- Updated dependencies [6e75d20]
- Updated dependencies [d8e32d1]
  - @colibri-social/space@0.4.0

## 0.0.5

### Patch Changes

- Updated dependencies [1ed3c64]
  - @colibri-social/space@0.3.0

## 0.0.4

### Patch Changes

- Updated dependencies [132dd5a]
  - @colibri-social/space@0.2.1

## 0.0.3

### Patch Changes

- Updated dependencies [152a8fb]
  - @colibri-social/space@0.2.0

## 0.0.2

### Patch Changes

- Updated dependencies [49310eb]
  - @colibri-social/space@0.1.1

## 0.0.1

### Patch Changes

- Updated dependencies [42ec07e]
  - @colibri-social/space@0.1.0
