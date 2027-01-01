# @colibri-social/bridge

## 0.1.64

### Patch Changes

- Updated dependencies [4bb9626]
  - @colibri-social/bridge-core@0.6.19
  - @colibri-social/bridge-discord@0.5.16

## 0.1.63

### Patch Changes

- d5038c2: Fixes names with colons showing wide full-width colons on Discord
- d5038c2: Bridges catch up after the AppView was unavailable. Events from the other service are saved and sent in order once it is back, and messages, edits, deletions, reactions and threads missed on Colibri are relayed after a reconnect, up to 24 hours back. Sending the same bridged message twice no longer creates a duplicate
- Updated dependencies [d5038c2]
- Updated dependencies [d5038c2]
  - @colibri-social/bridge-discord@0.5.15
  - @colibri-social/bridge-core@0.6.18

## 0.1.62

### Patch Changes

- @colibri-social/bridge-core@0.6.17
  - @colibri-social/bridge-discord@0.5.14

## 0.1.61

### Patch Changes

- @colibri-social/bridge-core@0.6.16
  - @colibri-social/bridge-discord@0.5.13

## 0.1.60

### Patch Changes

- 5802fd3: Import bridged messages under a nearby record key when the host refuses the original, and count relays that need a Space owner to sign in again apart from failures
- 1b35d57: Update dependencies to their latest minor and patch versions
- Updated dependencies [5802fd3]
- Updated dependencies [3476cd8]
- Updated dependencies [1b35d57]
  - @colibri-social/bridge-core@0.6.15
  - @colibri-social/bridge-discord@0.5.12

## 0.1.59

### Patch Changes

- d9d9092: Improves bridge import tier handling so small Discord servers still get longer history imports. In `@colibri-social/bridge-core`, `historyHorizon` replaces the connector's `countHistory`, and `HistoryCapOptions` takes `tiers` and `memberDays` instead of `days`.
- Updated dependencies [d9d9092]
  - @colibri-social/bridge-core@0.6.14
  - @colibri-social/bridge-discord@0.5.11

## 0.1.58

### Patch Changes

- Updated dependencies [d03963d]
  - @colibri-social/bridge-core@0.6.13
  - @colibri-social/bridge-discord@0.5.10

## 0.1.57

### Patch Changes

- 95c111e: History imports for large Spaces cover the last 7 days at most. A Space counts as large when the remote server has more than 1,000 members, or when any linked channel has more than 10,000 messages in its requested range. The limits are configurable through the `historyCap` bridge option, and the bridge reports capped Spaces in the `colibri_bridge_backfills_capped` metric.
- Updated dependencies [95c111e]
- Updated dependencies [b8aa336]
  - @colibri-social/bridge-core@0.6.12
  - @colibri-social/bridge-discord@0.5.9

## 0.1.56

### Patch Changes

- Updated dependencies [67c1939]
  - @colibri-social/bridge-discord@0.5.8
  - @colibri-social/bridge-core@0.6.11

## 0.1.55

### Patch Changes

- @colibri-social/bridge-core@0.6.10
  - @colibri-social/bridge-discord@0.5.7

## 0.1.54

### Patch Changes

- @colibri-social/bridge-core@0.6.9
  - @colibri-social/bridge-discord@0.5.6

## 0.1.53

### Patch Changes

- Updated dependencies [5c3e303]
  - @colibri-social/bridge-core@0.6.8
  - @colibri-social/bridge-discord@0.5.5

## 0.1.52

### Patch Changes

- Updated dependencies [01376c9]
  - @colibri-social/bridge-core@0.6.7
  - @colibri-social/bridge-discord@0.5.4

## 0.1.51

### Patch Changes

- Updated dependencies [ed7cf53]
  - @colibri-social/bridge-core@0.6.6
  - @colibri-social/bridge-discord@0.5.3

## 0.1.50

### Patch Changes

- dc4504c: Removes unused dependencies and dead code
- Updated dependencies [f855444]
- Updated dependencies [3799b4e]
- Updated dependencies [c5b30eb]
- Updated dependencies [dc4504c]
- Updated dependencies [ca427b5]
- Updated dependencies [53a327c]
- Updated dependencies [e001020]
  - @colibri-social/bridge-core@0.6.5
  - @colibri-social/bridge-discord@0.5.2

## 0.1.49

### Patch Changes

- fa6b50f: Have bridges report metrics to Grafana, with alerts on a new bridges dashboard.
- Updated dependencies [fa6b50f]
- Updated dependencies [fa6b50f]
  - @colibri-social/bridge-core@0.6.4
  - @colibri-social/bridge-discord@0.5.1

## 0.1.48

### Patch Changes

- Updated dependencies [7f4ae67]
- Updated dependencies [952005a]
- Updated dependencies [24912ae]
- Updated dependencies [7ef0290]
  - @colibri-social/bridge-core@0.6.3
  - @colibri-social/bridge-discord@0.5.0

## 0.1.47

### Patch Changes

- Updated dependencies [3432ca7]
  - @colibri-social/bridge-core@0.6.2
  - @colibri-social/bridge-discord@0.4.12

## 0.1.46

### Patch Changes

- @colibri-social/bridge-core@0.6.1
  - @colibri-social/bridge-discord@0.4.11

## 0.1.45

### Patch Changes

- Updated dependencies [7960075]
  - @colibri-social/bridge-core@0.6.0
  - @colibri-social/bridge-discord@0.4.10

## 0.1.44

### Patch Changes

- @colibri-social/bridge-core@0.5.9
  - @colibri-social/bridge-discord@0.4.9

## 0.1.43

### Patch Changes

- @colibri-social/bridge-core@0.5.8
  - @colibri-social/bridge-discord@0.4.8

## 0.1.42

### Patch Changes

- @colibri-social/bridge-core@0.5.7
  - @colibri-social/bridge-discord@0.4.7

## 0.1.41

### Patch Changes

- @colibri-social/bridge-core@0.5.6
  - @colibri-social/bridge-discord@0.4.6

## 0.1.40

### Patch Changes

- @colibri-social/bridge-core@0.5.5
  - @colibri-social/bridge-discord@0.4.5

## 0.1.39

### Patch Changes

- 06e34d7: Stop bridges from posting old Colibri messages again. Bridges match their stored messages and threads under both space URI formats, send nothing for an edit of a message they never sent, and skip new messages older than a day. The AppView no longer streams or notifies messages older than a day that a repo recovery picks up.
- Updated dependencies [06e34d7]
  - @colibri-social/bridge-core@0.5.4
  - @colibri-social/bridge-discord@0.4.4

## 0.1.38

### Patch Changes

- @colibri-social/bridge-core@0.5.3
  - @colibri-social/bridge-discord@0.4.3

## 0.1.37

### Patch Changes

- @colibri-social/bridge-core@0.5.2
  - @colibri-social/bridge-discord@0.4.2

## 0.1.36

### Patch Changes

- @colibri-social/bridge-core@0.5.1
  - @colibri-social/bridge-discord@0.4.1

## 0.1.35

### Patch Changes

- Updated dependencies [6cd05d3]
  - @colibri-social/bridge-core@0.5.0
  - @colibri-social/bridge-discord@0.4.0

## 0.1.34

### Patch Changes

- Updated dependencies [0d28440]
  - @colibri-social/bridge-core@0.4.0
  - @colibri-social/bridge-discord@0.3.31

## 0.1.33

### Patch Changes

- @colibri-social/bridge-core@0.3.3
  - @colibri-social/bridge-discord@0.3.30

## 0.1.32

### Patch Changes

- @colibri-social/bridge-core@0.3.2
  - @colibri-social/bridge-discord@0.3.29

## 0.1.31

### Patch Changes

- @colibri-social/bridge-core@0.3.1
  - @colibri-social/bridge-discord@0.3.28

## 0.1.30

### Patch Changes

- Updated dependencies [d49a097]
  - @colibri-social/bridge-core@0.3.0
  - @colibri-social/bridge-discord@0.3.27

## 0.1.29

### Patch Changes

- @colibri-social/bridge-core@0.2.26
  - @colibri-social/bridge-discord@0.3.26

## 0.1.28

### Patch Changes

- @colibri-social/bridge-core@0.2.25
  - @colibri-social/bridge-discord@0.3.25

## 0.1.27

### Patch Changes

- Updated dependencies [7ce42b9]
  - @colibri-social/bridge-core@0.2.24
  - @colibri-social/bridge-discord@0.3.24

## 0.1.26

### Patch Changes

- Updated dependencies [19be678]
  - @colibri-social/bridge-core@0.2.23
  - @colibri-social/bridge-discord@0.3.23

## 0.1.25

### Patch Changes

- @colibri-social/bridge-core@0.2.22
  - @colibri-social/bridge-discord@0.3.22

## 0.1.24

### Patch Changes

- @colibri-social/bridge-core@0.2.21
  - @colibri-social/bridge-discord@0.3.21

## 0.1.23

### Patch Changes

- @colibri-social/bridge-core@0.2.20
  - @colibri-social/bridge-discord@0.3.20

## 0.1.22

### Patch Changes

- @colibri-social/bridge-core@0.2.19
  - @colibri-social/bridge-discord@0.3.19

## 0.1.21

### Patch Changes

- @colibri-social/bridge-core@0.2.18
  - @colibri-social/bridge-discord@0.3.18

## 0.1.20

### Patch Changes

- @colibri-social/bridge-core@0.2.17
  - @colibri-social/bridge-discord@0.3.17

## 0.1.19

### Patch Changes

- @colibri-social/bridge-core@0.2.16
  - @colibri-social/bridge-discord@0.3.16

## 0.1.18

### Patch Changes

- @colibri-social/bridge-core@0.2.15
  - @colibri-social/bridge-discord@0.3.15

## 0.1.17

### Patch Changes

- @colibri-social/bridge-core@0.2.14
  - @colibri-social/bridge-discord@0.3.14

## 0.1.16

### Patch Changes

- @colibri-social/bridge-core@0.2.13
  - @colibri-social/bridge-discord@0.3.13

## 0.1.15

### Patch Changes

- @colibri-social/bridge-core@0.2.12
  - @colibri-social/bridge-discord@0.3.12

## 0.1.14

### Patch Changes

- @colibri-social/bridge-core@0.2.11
  - @colibri-social/bridge-discord@0.3.11

## 0.1.13

### Patch Changes

- @colibri-social/bridge-core@0.2.10
  - @colibri-social/bridge-discord@0.3.10

## 0.1.12

### Patch Changes

- @colibri-social/bridge-core@0.2.9
  - @colibri-social/bridge-discord@0.3.9

## 0.1.11

### Patch Changes

- @colibri-social/bridge-core@0.2.8
  - @colibri-social/bridge-discord@0.3.8

## 0.1.10

### Patch Changes

- @colibri-social/bridge-core@0.2.7
  - @colibri-social/bridge-discord@0.3.7

## 0.1.9

### Patch Changes

- Updated dependencies [e23e784]
  - @colibri-social/bridge-core@0.2.6
  - @colibri-social/bridge-discord@0.3.6

## 0.1.8

### Patch Changes

- @colibri-social/bridge-core@0.2.5
  - @colibri-social/bridge-discord@0.3.5

## 0.1.7

### Patch Changes

- @colibri-social/bridge-core@0.2.4
  - @colibri-social/bridge-discord@0.3.4

## 0.1.6

### Patch Changes

- @colibri-social/bridge-core@0.2.3
  - @colibri-social/bridge-discord@0.3.3

## 0.1.5

### Patch Changes

- @colibri-social/bridge-core@0.2.2
  - @colibri-social/bridge-discord@0.3.2

## 0.1.4

### Patch Changes

- @colibri-social/bridge-core@0.2.1
  - @colibri-social/bridge-discord@0.3.1

## 0.1.3

### Patch Changes

- Updated dependencies [d698add]
- Updated dependencies [d698add]
  - @colibri-social/bridge-core@0.2.0
  - @colibri-social/bridge-discord@0.3.0

## 0.1.2

### Patch Changes

- Updated dependencies [3ab9187]
  - @colibri-social/bridge-discord@0.2.0
  - @colibri-social/bridge-core@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [326c689]
  - @colibri-social/bridge-core@0.1.1
  - @colibri-social/bridge-discord@0.1.1

## 0.1.0

### Minor Changes

- 6e75d20: Adds bridges that relay channels, their threads, mentions, forwards and optionally moderation between a community and another chat service, starting with Discord, and can import a channel's earlier history, and indexes a message or reaction only when its author may post in that channel

### Patch Changes

- Updated dependencies [6e75d20]
  - @colibri-social/bridge-core@0.1.0
  - @colibri-social/bridge-discord@0.1.0
