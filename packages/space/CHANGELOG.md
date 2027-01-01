# @colibri-social/space

## 0.13.9

### Patch Changes

- 8b71faf: Failures of a Space's host are answered as a 502 instead of an internal error
- 87899ad: A record that a Space's host refuses because of its message link is answered as a 400 instead of an internal error

## 0.13.8

### Patch Changes

- 48024db: Caches parsed DID documents, credential keys and Space references

## 0.13.7

### Patch Changes

- 5802fd3: Import bridged messages under a nearby record key when the host refuses the original, and count relays that need a Space owner to sign in again apart from failures
- 1c6e030: Speed up credential exchanges with Space hosts
- 3476cd8: Update the AT Protocol packages from alpha builds to stable releases

## 0.13.6

### Patch Changes

- 350e223: Messages read in the order their Space's host received them. A reply always sits below the message it answers, even when the sender's clock runs behind. Moved messages show up at the bottom of the channel they were moved to and return to their old position when moved back. Replies to a moved message show the message they answer. The Space's host records each message's position in the Space, so another AppView rebuilds the same order. Message views carry the position as `placement`, and read cursors and unread counts follow it.

## 0.13.5

### Patch Changes

- dc4504c: Removes unused dependencies and dead code
- 85dcb40: Owners of a Space hosted on their own PDS can give the AppView that server's rate limit bypass key (`PDS_RATE_LIMIT_BYPASS_KEY`). The AppView checks the key against the server before it stores it, then sends it only to that server and only on calls for that Space. Bridges, history imports and sync for the Space then skip the server's rate limits. History imports for these Spaces run at up to 25 messages per second with bursts of 1,000, configurable with `BRIDGE_IMPORT_RATE_WITH_KEY` and `BRIDGE_IMPORT_BURST_WITH_KEY`. When the server stops accepting the key, the AppView marks it as stopped working and stops sending it. Hosting details show the key's state without revealing the key.

## 0.13.4

### Patch Changes

- 7f4ae67: A Space host that doesn't answer in time now gets a 504 `UpstreamTimeout` reply, which bridges retry. It used to get a 500. Bridged messages still post when the Space's host has lost the author's cached avatar, just without the avatar, and the bridge uploads the avatar again after a failed replacement. Removing a Space's picture or banner works when the host has lost the other image. Other writes that refer to a missing file answer 400 `BlobNotFound`. A failed profile cache write no longer fails `actor.getProfile`, and `community.listMigratable` reads legacy communities eight at a time.
- 24912ae: History imports back off when a Space host rate limits a community. The AppView answers a host's rate limit with a 429 and a `Retry-After` header, and stops calling that host for the community until the wait passes. Bridge rate limits carry `Retry-After` too. Imports are budgeted per community at 50 messages, refilling 0.4 a second, and bridge blob uploads at 20, refilling 0.5 a second.
  
  The bridge holds every write for a community until its `Retry-After` or `ratelimit-reset` passes. It retries rate-limited attachment and avatar uploads, so imported history keeps its files. Waits with a retry hint don't count toward a backfill's retries. A bridge runs one history import per community at a time, and three at most (`maxConcurrentBackfills`). The Discord connector logs `discord.rateLimited` when Discord holds a request.
- 4d12185: The AppView sends far fewer requests to Space hosts. A Space with no write for 30 minutes (`SYNC_IDLE_AFTER_SECONDS`) stops renewing its notify registration and is swept once an hour (`SYNC_IDLE_SWEEP_SECONDS`). The first write after the registration lapses still reaches the AppView through the host's expiry notice, which re-registers the Space and catches up. Set `SYNC_IDLE_AFTER_SECONDS=0` to keep every registration renewed.
  
  `PDS_LOCAL_URL` sends calls for `PDS_URL` to a local address, so a node running next to its PDS skips the public network. When the local address can't be reached, calls go to `PDS_URL` for a minute before the AppView tries the local address again. The main node's compose file joins the AppView to the PDS's Docker network (`PDS_NETWORK`) and points `PDS_LOCAL_URL` at `http://pds:3000`.
  
  History imports write each request to the Space host in one commit, and fall back to one write per message when the host refuses the batch.

## 0.13.3

### Patch Changes

- 816acef: Spaces whose host account is connected through OAuth can upload a picture or banner again. Blob uploads now sign in with the host session, and a refused upload reports why. Uploads for password-hosted Spaces renew an expired session before they give up.
- 8a75c8c: Emoji lookups for an account whose repo is gone, deactivated or taken down return an empty catalog.

## 0.13.2

### Patch Changes

- 1f14c06: Creating or reconnecting a Space on your own account works on PDSes that enforce space permissions. The sign-in asks for a new host permission set that covers the Space's own records, plus access to its emoji.

## 0.13.1

### Patch Changes

- f309abb: Fixes a new Space answering `CommunityNotFound` for about a second after `community.create` or `community.adopt` returns. Both now wait up to 5 seconds until the Space and its creator's membership are readable before they respond. Clients that loaded the Space's members right after creating it kept showing "Members didn't load" until a reload.
  
  Fixes the polyfill refusing `social.colibri.beta.actor.remoteSpace` records. Accounts whose data the AppView hosts can now record the Spaces they joined in their preferences space.
  
  Fixes a polyfill migration failing with `VerificationFailed` after the account's server started publishing its `#atproto_kem` key. `kemKeyFor` fetches the DID document again when the cached one has no KEM key.
  
  Fixes space credentials for an account that moved to another server. When the server from the cached DID document refuses `authorizeSpaceSync`, the AppView resolves the account's current server and asks that one. Until the cache expired, `grantSpaceAccess` failed with `UpstreamFailure` and a migrated account's data stayed hosted by the AppView.

## 0.13.0

### Minor Changes

- fb47131: `getCommunity` reports in `viewer.preferencesAccessUntil` until when this AppView can read the caller's preferences space. The field is missing when it holds no access, so a client on another AppView knows to grant access again. `SpaceCredentials` has a new `expiry(space)` method that returns the expiry of a held credential.

## 0.12.1

### Patch Changes

- dbd18da: Move to the `0.0.0-spaces-alpha-20261124235736` atproto packages, which address spaces as `at:space/{did}/{type}/{skey}`, drop the `legacySpaceUris` feature and `LEGACY_SPACE_URIS`, rewrite stored `at://{did}/space/...` URIs to the new form, and keep indexing records that still embed the old form

## 0.12.0

### Minor Changes

- 3b3b2b7: Moves Spaces support to the November 12, 2026 alpha (`0.0.0-spaces-alpha-20261112204144`). PDSes on the November 5 alpha can't talk to this release.
  
  The AppView now serves three new protocol methods and drops the old ones:
  
  - `com.atproto.managedspace.checkAccess` replaces `checkUserAccess`. It answers `read` and `write` together, and answers both as `false` when the request names no repo.
  - `com.atproto.space.confirmRegistration` echoes the challenge when the token is the one the AppView issued for that space.
  - `com.atproto.space.notifySpaceUpdate` replaces `notifyWrite` and `notifySpaceDeleted`. It authenticates with the per-space token in the body and rejects any other token with `InvalidRequest`. A deletion notice only drops the space once reauthorizing answers `SpaceDeleted`.
  
  The sync engine registers for notifications through `authorizeSpaceSync` and reauthorizes every space before its credential expires. A writer the space host lists as removed is dropped. A repo whose host answers `RepoNotFound` is kept as an empty repo.
  
  `notify_registrations` stores a stable random token per space in place of the service ID. The migration drops existing registrations, and the AppView registers again on its next authorization.
  
  Lexicons:
  - The vendored `com.atproto.space`, `memberspace`, `managedspace` and `personalspace` lexicons follow atproto `d4def6e9`.
  - The eight `social.colibri.beta` space types name themselves with `title` in place of `name`.
  
  `@colibri-social/space`:
  - `SpaceClient.listWriters` and `allWriters` replace `listRepos` and `allRepos`, and return `repoWrite` and `repoRemoved` entries. `registerNotify` and `unregisterNotify` are gone.
  - `SpaceCredentials` takes a `notify` provider, reports `spaceRev`, and adds `reauthorize`. `AccountNotAuthorized` counts as a refusal. `RegistrationNotConfirmed` and `UpstreamFailure` count as upstream failures.
  - MACs use `Accept-Signature` and HTTP Message Signatures. `MacProof` carries `keyShare`, `sharedSecret` and the response `headers`.
  - `PdsClient.putMembers` and `removeMembers` replace `putMember` and `removeMember`. `createSpace`, `getSpace` and `listSpaces` return `space` in place of `uri`.
  
  `@colibri-social/identity`:
  - `IdentityResolver` takes an optional `fetch`. The alpha `@atproto/identity` resolves through an SSRF-protected fetch that refuses `http:` and private addresses, so the AppView passes the platform fetch outside production and whenever `PLC_URL` is plain `http:`. `DidDocumentSpaceHostResolver` in `@colibri-social/space` takes the same option.
  
  `@colibri-social/space-sync`:
  - `SpaceSyncEngine` drops the `syncerService` option and adds `notifyRepoRemoved`, `confirmSpaceDeleted` and `renewLapsedRegistration`.

## 0.11.1

### Patch Changes

- 19be678: Update Spaces support to the November 5 alpha (`0.0.0-spaces-alpha-20261105160032`). STAR archives from `getRepo` use the new control-byte framing through the `@atproto/space` helpers, so the AppView needs a PDS on the same alpha. `@atproto/star` is pinned to the alpha build, because its caret range otherwise resolves to a broken `0.0.0-stage` release. The vendored atproto space lexicons move to `704b9e2a`, which adds `RepoTakendown` and `RepoDeactivated` to `getSpaceCredential` and `listRepos`. A suspended space keeps its synced data and retries, as before.

## 0.11.0

### Minor Changes

- e3aa164: Address reactions and replies by full record URI. `social.colibri.beta.reaction` gains an optional `uri` and `social.colibri.beta.message` an optional `parentUri`, next to the existing `target` and `parent` references. The projections read the URI first and fall back to the reference when the URI is missing, unparseable, in another space, or in another collection. `bridge.addReaction` takes an optional `uri`, and `bridge.postMessage` and `bridge.importMessages` take an optional `parentUri`. Records the community writes for a bridge carry both forms.
  
  `reactionEvent` gains `uri` for the target message and `reaction` for the reaction record itself, and its `target` now follows the URI when the record has one. Deleting a reaction record now publishes a `reactionEvent` with `event: "delete"`. A `messageEvent` delete carries `subjectUri`. `RecordDelete` in `@colibri-social/space-sync` carries the removed record's `previous` value when the store held it. `@colibri-social/space` adds `sameSpaceRecordPointer`, `tryParseSpaceRecordUri` and `trySpaceRecordUri`.

## 0.10.0

### Minor Changes

- b3f77f4: Update Spaces support to the October 29 alpha (`0.0.0-spaces-alpha-20261029171913`). The vendored atproto lexicons move to `5d88b414` and replace `com.atproto.simplespace` with the `com.atproto.space` lifecycle methods and the `memberspace`, `managedspace` and `personalspace` policies. `PdsClient.createSpace` and `updateSpace` take a single `policy`, built with `memberspacePolicy` or `managedspacePolicy`. Community profile spaces are created as a member space with `publicRead`, and every other community space as a managed space. The AppView serves `com.atproto.managedspace.checkUserAccess`, treats `SpaceNotFound` from `getSpaceCredential` as a refusal, and on startup moves existing profile spaces to the public member space policy.

## 0.9.0

### Minor Changes

- 73d1143: Let owners host a community on an account of their own through OAuth, and move a community account off this AppView's PDS. `social.colibri.beta.community.authorizeHost` starts a sign-in as the community account, which adopts it as a new community or reconnects an existing one, and `getHostAuthorization` reports the outcome. `getHosting` tells administrators where the account lives and whether the AppView needs a new sign-in. `handOverHost` sets the owner's email on an account this AppView hosts and returns a new password that works for 60 minutes, after which the AppView replaces it unless the account moved. A community whose account moved to another server asks for a sign-in again, and its password is no longer reset on this AppView's PDS. Host sign-in needs `HOST_OAUTH_PRIVATE_KEY`, and `HOST_OAUTH_RETURN_URL` sets where the browser lands afterwards. The permission set for managing communities includes the four new methods.

### Patch Changes

- 7097dbf: Refuse a message whose record key isn't a TID, or whose record key or `createdAt` is more than 15 minutes ahead of the server clock. Refuse a newly created message whose record key is more than 24 hours older than the commit that created it, except for history a bridge imported. A thread's last activity never moves past the server clock. Add `pnpm --filter @colibri-social/appview purge-future-messages`, which lists projected messages dated more than 15 minutes ahead and the thread activity it would rewind, and deletes them with `--apply`.

## 0.8.0

### Minor Changes

- 0b325da: Update Spaces support to the October 22 alpha (`0.0.0-spaces-alpha-20261022141228`). Space credentials are requested with a JSON body and presented with the `Atproto-Space-Credential` scheme. Space hosts resolve through `#atproto_pds`. Commits and records are verified with MACs keyed against each author's `#atproto_kem` key, and full repos arrive as STAR archives. Accounts that haven't published a KEM key can't be synced until their PDS publishes one.

## 0.7.0

### Minor Changes

- 384edf8: `blob.get` streams large blobs while it checks their CID, so the AppView no longer holds whole videos in memory. A CID mismatch found at the end aborts the connection. The blob cache only keeps blobs up to 16 MB, keys entries by DID, space and CID, and shares one upstream fetch between concurrent requests for the same blob. Blobs outside the media types are served as sandboxed `application/octet-stream` downloads, and missing and rejected blobs are logged with a code. `XrpcClient.stream` applies its timeout to the response headers only and aborts a body that sends nothing for `idleTimeoutMs`, 30 seconds by default

## 0.6.0

### Minor Changes

- 56da297: Communities can have custom emoji and emoji packs. They're stored as Bluemoji records in the community's own repo, any repo's emoji can be listed with `emoji.getCatalog`, and changes reach clients live through `emojiEvent`.

## 0.5.0

### Minor Changes

- ef70f83: Targets the 2026-10-01 atproto Spaces alpha. Space credentials are bound with HTTP Message Signatures and carry the audience of each request, a revoked or rejected credential is replaced once through a fresh delegation, sync follows `spaceRev` and catches up from `listRepos` after a gap, and `createSpace` sends `spaceType`. The vendored space lexicons move to atproto `679724ad`.

## 0.4.0

### Minor Changes

- 6e75d20: Adds bridges that relay channels, their threads, mentions, forwards and optionally moderation between a community and another chat service, starting with Discord, and can import a channel's earlier history, and indexes a message or reaction only when its author may post in that channel
- d8e32d1: Spaces now carry separate read and write policies, and a space credential no longer implies the right to post

## 0.3.0

### Minor Changes

- 1ed3c64: Presence now carries one activity per service an actor shares from, including what they are playing on atmosphere.games

## 0.2.1

### Patch Changes

- 132dd5a: Send the repo parameter com.atproto.space.getBlob requires, so a message attachment in a permissioned space is served instead of failing with UpstreamFailure

## 0.2.0

### Minor Changes

- 152a8fb: Keep using a space credential that is still valid when nothing can mint a delegation token for it

## 0.1.1

### Patch Changes

- 49310eb: Move every Colibri schema to the `social.colibri.beta.*` namespace

## 0.1.0

### Minor Changes

- 42ec07e: Initial release
