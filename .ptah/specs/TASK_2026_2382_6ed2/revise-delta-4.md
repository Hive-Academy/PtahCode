# Revise delta 4 — PR #1611 unresolved review threads

All code changes are in `libs/frontend/git-ui/src/lib/services/git-status.service.ts`.
Tests are in `git-status.service.spec.ts`, in the `when the git:info read itself fails` block.
Each new test failed before the fix (6 of 70 red) and passes after it.

| Thread | Change | Test |
| --- | --- | --- |
| PRRT_kwDOPngTds6-qeBw (Major) | `:774`: the inactive-root branch now publishes only healthy results (`reason === null`). An older structured `statusUnavailable` can no longer overwrite a newer watcher failure in the cache. | `does not let an older structured failure overwrite a newer watcher failure of an inactive root (#1602)` |
| PRRT_kwDOPngTds6-qeB4 (Major) | `:357`, `:719-728`, `:813`: a new map `latestReadByRoot` tracks the newest read generation per root. `isCurrent` checks that map, not the global `fetchGeneration`. A switch-back that skips the fetch no longer supersedes the root's own in-flight Retry. Each entry is deleted when its read settles. `fetchGeneration` still controls `isLoading`. | `applies a healthy Retry that resolves after the user switched away and back inside the timeout backoff (#1602)` |
| PRRT_kwDOPngTds6-qeCB (Major) + PRRT_kwDOPngTds6-qeCK (Minor) | `:345`, `:844-845`: a new map `lastFailureSeq` holds the newest accepted failure per root. It is separate from `lastHealthySeq`. A failure older than that seq is rejected before it can change signals or `lastTimeoutAt`. Healthy outcomes are still always accepted, so a healthy Retry after a failure push still works. | `keeps the backoff of a newer timeout (watcher push \| newer read) when an older read fails differently (#1602)` |
| PRRT_kwDOPngTds6-qeB- (Major) + PRRT_kwDOPngTds6-qeCZ (Minor), workspace removal | `:351`, `:517-519`, `:730-732`, `:742`, `:809`: `removeWorkspaceState` stamps `removedAtSeq` for the root. A read that started before that stamp returns before it touches backoff, observations, outages or caches, on both success and failure paths. Background settlement for roots that were only switched away from is unchanged. | `discards a healthy result \| timeout of a read pending when its workspace was removed, so reopening reads again` |
| PRRT_kwDOPngTds6-qeCQ (Minor), snackbar shown while the panel is open | **No change.** The `panelOpen` state exists only as a component signal in `libs/frontend/chat/.../electron-shell.component.ts:620` and `app-shell.component.ts:194`. It is passed as an input to `notification-snackbar.component.ts:29`. `GitStatusAttentionService` cannot read it, and no service exposes it. A fix means recording presentation in the snackbar presenter or moving panel state into `NotificationService`, both in `notification-center`, `chat` or `core`. That is outside this delta's file scope. The finding is valid. It is a cosmetic missed toast, not a load or correctness problem. It is recorded as a follow-up. |

Note on the brief: it listed finding 5 as qeCQ with the workspace-removal description. In the
thread dump, qeCQ is the panel-open finding. The workspace-removal finding is in qeB- and qeCZ,
which this delta fixes.

## Verification

- `npm run verify -- --related -p @ptah-extension/git-ui` exited 0 with "1 task: 1 succeeded".
  Nx did not inline the Jest output.
- Direct run of the two specs (`npx jest --config libs/frontend/git-ui/jest.config.ts --runInBand
  --coverage=false --runTestsByPath git-status.service.spec.ts git-status-attention.service.spec.ts`)
  reported 82 passed, 82 total.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/git-ui` exited 0 with "2 tasks: 2 succeeded".

## Round 2 (delta-5)

Source: `review-codex-delta-5.md`. The four round-1 maps (`lastHealthySeq`, `lastFailureSeq`,
`removedAtSeq`, `latestReadByRoot`) are replaced by one per-root read record,
`RootReads { pending, latest, healthySeq, failureSeq }`
(`libs/frontend/git-ui/src/lib/services/git-status.service.ts:247`), held in `rootReads` (:361).
A record exists only while at least one read of the root is in flight.

### #1 Moderate: removed roots kept ordering state indefinitely

- Change: `fetchGitInfo` creates or reuses the record, then sets `pending++` and `latest = generation` (~:723-739).
  `finally` runs `pending--` and deletes the record when it reaches 0 and is still the
  mapped one (:820). `removeWorkspaceState` deletes the record and keeps no tombstone (:520).
  `noteTimeout` reads and writes watermarks only on an existing record (:851). With no read in
  flight there is nothing to fence, so it records nothing.
- Tests: `keeps per-root read records only while a read is in flight` (spec :1371). The map size
  is 0 after a load, after watcher pushes, after a pending read is removed, and after that read
  settles.

### #2 Moderate: an older same-root RPC could overwrite a newer inactive snapshot or clear a newer timeout

- Change: `isOwner()` (:735) requires the mapped record to be this read's record and
  `latest === generation`. Both the success path (:749) and the catch path (:816) return before
  `noteTimeout`, the cache, the backoff or the signals when the read is not the owner.
  `isCurrent` is now only `isActive(root)`. A healthy result of the newest read stays accepted
  after a watcher failure, because `healthySeq` never rejects a healthy outcome.
- Tests: `keeps the newer read (%s) of an inactive root when an older healthy read settles after it`
  (spec :1401). The table covers a healthy newer read (no RPC on switch back, branch `new`) and
  a newer timeout (at +6 s, no RPC, `statusUnavailable` `'timeout'`). Both cases failed before
  the change.

### #3 Minor: the inactive structured-failure guard lacked a direct test; the removal table lacked a rejection

- Tests: `keeps the cached healthy snapshot when an unfenced structured failure settles for an inactive root`
  (spec :1445). The removal table gets a `rejected RPC` row (spec :1309).
  `drops a pre-removal read that settles after reopening while the new read still owns loading`
  (spec :1342) checks that `isLoading` stays true and that the old branch is never shown. These
  tests pass on both versions of the code and cover the guards.

### Verification (round 2)

- Red first: the new spec run showed 3 failed and 73 passed (the map-bounds test and both inactive
  out-of-order rows).
- `npx jest --config libs/frontend/git-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  with `git-status.service.spec.ts` and `git-status-attention.service.spec.ts`: 2 suites and 88/88 tests passed.
- `npm run verify -- --related -p @ptah-extension/git-ui`: exit 0 (log `.ptah/tmp/verify-related-r6.log`).
- `npm run verify -- -t lint,typecheck -p @ptah-extension/git-ui`: exit 0, 2 tasks succeeded
  (log `.ptah/tmp/verify-lt-r6.log`).
- Not run: build, typecheck-templates (no template change) and the Electron visual check.
  Nothing was committed.
