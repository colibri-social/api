---
"@colibri-social/space": patch
"@colibri-social/space-sync": patch
"@colibri-social/community": patch
"@colibri-social/appview": patch
---

The AppView sends far fewer requests to Space hosts. A Space with no write for 30 minutes (`SYNC_IDLE_AFTER_SECONDS`) stops renewing its notify registration and is swept once an hour (`SYNC_IDLE_SWEEP_SECONDS`). The first write after the registration lapses still reaches the AppView through the host's expiry notice, which re-registers the Space and catches up. Set `SYNC_IDLE_AFTER_SECONDS=0` to keep every registration renewed.

`PDS_LOCAL_URL` sends calls for `PDS_URL` to a local address, so a node running next to its PDS skips the public network. When the local address can't be reached, calls go to `PDS_URL` for a minute before the AppView tries the local address again. The main node's compose file joins the AppView to the PDS's Docker network (`PDS_NETWORK`) and points `PDS_LOCAL_URL` at `http://pds:3000`.

History imports write each request to the Space host in one commit, and fall back to one write per message when the host refuses the batch.
