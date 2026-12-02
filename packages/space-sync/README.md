# @colibri-social/space-sync

Keeps a local, up-to-date copy of an atproto permissioned space.

## Push and sweep

`SpaceSyncEngine` runs both:

- **Push.** Every `authorizeSpaceSync` call carries a notify endpoint and a
  per-space token, which registers this service on the space host. The engine
  reauthorizes each space before its credential expires to keep the
  registration alive. When a member writes, their host tells the authority,
  which sends `notifySpaceUpdate` to registered syncers. `notifyWrite(space, repo)`
  enqueues that repo
- **Sweep.** Every `sweepIntervalMs`, `listWriters` gives the authority's view of
  the writer set with each repo's revision. Anything ahead of our cursor is
  enqueued, and anything removed or missing is dropped

## Idle spaces

With the `idle` option, a space that has had no write for `idleAfterMs` stops
renewing its registration and is swept once every `idleSweepIntervalMs`. Its own
sweeps don't count as writes. The space host keeps a lapsed registration and
sends a `registrationExpired` notice on the first write after the lapse.
`renewLapsedRegistration(space, spaceRev)` re-registers the space, marks it
active and catches up, with a full sweep when the engine holds no space revision
for it yet.

On start, a space whose stored registration expired less than
`idleSweepIntervalMs` ago counts as active. The first idle sweep of every other
space lands at a fixed offset within the interval, so the spaces spread out.

## Fail handling

A repo that fails records `consecutiveFailures` and a `retryAfter`, backing off
exponentially to an hour. The sweep skips a repo that is still backing off.

|                                                           |                                          |
| --------------------------------------------------------- | ---------------------------------------- |
| the host no longer retains our `since` revision           | full recovery from the CAR               |
| the account is taken down, suspended or deactivated       | drop the repo                            |
| the host has no repo for the account                      | clear the copy and keep the repo empty   |
| the set hash disagrees with a verified commit             | full recovery                            |
| the authority says the space is deleted                   | drop the space and forget the credential |
| anything else                                             | back off and retry, keeping the copy     |

Treating an outage as a deletion would throw away a correct copy, so an
unrecognised error is never allowed to mean "gone".

## Seeing it in context

Colibri's own write-up of this algorithm is in
[the docs](https://colibri.social/docs/developers/architecture/sync).
