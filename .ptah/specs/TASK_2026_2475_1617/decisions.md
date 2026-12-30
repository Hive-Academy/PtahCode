# Decisions

## Finding 1 (Moderate) - inactive RPC result overwrites a newer failure

**Already fixed on this base, no further code change.**

Commit `d130acd367` ("order overlapping git status reads per root", the final
commit of PR #1611) restricts inactive RPC publication to healthy results
(`git-status.service.ts`, the `!isCurrent()` branch: only
`hasUsableData && reason === null` is published) and adds per-root read
ownership (`RootReads.latest`), so a superseded read returns before touching
the cache, the backoff or the signals.

Regression evidence already on `main`:
`git-status.service.spec.ts` -> "does not let an older structured failure
overwrite a newer watcher failure of an inactive root (#1602)".

Added here: "keeps a newer timeout of an inactive root when an older RPC fails
with another reason (#1617)", which combines findings 1 and 2 and asserts both
the cached reason and the timeout backoff. Verified to fail against
`d130acd367^` (the pre-fix service) and pass now.

## Finding 2 (Moderate) - older failed RPC clears a newer timeout backoff

**Already fixed on this base, no further code change.**

`RootReads` keeps `failureSeq` separate from `healthySeq`; a failure older than
either watermark is dropped before it mutates `lastTimeoutAt`. A superseded
read is also rejected by ownership before `noteTimeout` runs.

Regression evidence already on `main`:
`git-status.service.spec.ts` -> "keeps the backoff of a newer timeout (%s) when
an older read fails differently (#1602)" (watcher-push and newer-read variants).

## Finding 3 (Minor) - replaced presentation inherits the active clock

**Fixed here** in `notification.service.ts` (`upsert`): when a presentation key
changes for a Git-sourced item and a clock is already running, the clock is
reset to the item's full duration (`transientDuration`) and restarted from now
(unless paused). Other sources keep the previous expiry, so a flapping source
cannot renew its snackbar forever. Spec: "restarts a Git warning clock when its
presentation is replaced (#1617)" - verified to fail on the pre-fix file - and
"keeps the remaining clock of a replaced non-Git warning presentation".

## What remains open, and why

The issue's Direction proposes a **host-side observation sequence** shared by
`git:info` responses and watcher pushes. That is the only way to order a late
healthy RPC against a newer failure push correctly: renderer sequence numbers
are assigned at dispatch (RPC) or arrival (push), which is not host read order,
so any renderer-only fence on healthy results can drop a real recovery.
Implementing it means a new field on `GitInfoResult`/`GitStatusUpdatePayload`,
a counter in the backend `git-info.service.ts` (3638 lines) and the Electron
`git-watcher.service.ts` (1289 lines), plus renderer reconciliation. That is a
cross-cutting design, so it is deliberately left out of this task.

Remaining known limits (unchanged, from the issue):

- A late healthy result can still overwrite a newer healthy cache observation
  while the root is inactive (needs the host sequence).
- A warning that expired while the dock hid it toasts only on the next return
  to that root (tracked in #1620).
- Cache (12 roots) and outage-list (32) eviction can let a still-failing root
  toast again (separate, unchanged).
