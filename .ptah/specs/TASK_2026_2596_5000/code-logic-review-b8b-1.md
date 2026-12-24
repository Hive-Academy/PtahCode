# Code Logic Review — `TASK_2026_2596_5000` (batch B8b-1)

Reviewed-Run: d8a5de75-510e-408c-922a-e74ba59648f3

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 4/10 (a main path returns a wrong result; the gate logic is otherwise sound) |
| Assessment | NEEDS_REVISION |
| Blocking / Serious / Moderate / Minor | 1 / 0 / 3 / 2 |

Paths: `svc` = `libs/frontend/core/src/lib/services/electron-layout.service.ts`, `spec` = its spec,
`host` = `libs/backend/rpc-handlers/src/lib/handlers/workspace-activation.ts`.

## Open defects

### D1 Blocking: a successful open of a new folder returns `superseded`

- Where: `svc:204-219` and `svc:483-497`, together with `host:545-552`.
- Sequence: one folder is open. `activateFolder('/new')` or a pick of a new folder runs.
  At commit the host calls `addFolder` before `setPendingOrigin` (`host:546-551`). That sends
  `WORKSPACE_CHANGED` with `origin: null` and the old path
  (`apps/ptah-electron/src/activation/workspace-restore.ts:155-182`,
  `electron-workspace-provider.ts:129-144`). `setActiveFolder` then sends a second push with the origin.
- The renderer takes the first push as foreign. It calls `supersedeWorkspaceSwitch`, which bumps
  `_switchId` and clears the pending origin. `wanted()` is false.
- Effect: the host commits and the list shows `/new`, but the caller gets `{kind:'superseded'}`.
  A caller treats this as abandoned and does not continue. This is the normal "add a second folder" path.
- Proof: temporary spec, real push order: result `superseded`, active folder `/new`.
- Fix (both sides): the host sets the origin before `addFolder` and again before `setActiveFolder`.
  The renderer keeps the commit origin on the attempt and ignores every push that carries it.
  `_pendingOriginRef` is cleared after the first match (`svc:212`), so a host fix alone is not enough.

### D2 Moderate: an ordinary picker or sync holds the departure gate

- Where: `svc:630`, `svc:640` and `svc:594-609`.
- Sequence: a commit is in flight. The user starts `addFolder()` and its dialog stays open. Then
  `whenCommitSettled()` runs. Invalidation or the terminal answer arrives, but every real-state read
  is refused while ordinary work is pending.
- Effect: leaving, and any new activation, waits until the dialog closes (up to the 300 s timeout).
  After it closes, the wait goes on for up to 15 s more, because nothing wakes the backoff timer.
  A foreign push during the sleep is also not shown until the next round.
- Proof: pending after 120 s, still pending at dialog close, settled 15 s later.
- Fix: wake the retry timer when `ordinarySwitches` drains and when a push arrives.

### D3 Moderate: a rejected quick switch shows a folder the host never had

- Where: `svc:920` and `svc:971-978` (rollback to the optimistic `previousIndex`).
- Sequence: host at `/a`. Click `/b`, then `/c` within 100 ms. The host answers `success:false` for `/c`.
- Effect: the list shows `/b`; the host is at `/a`; the coordinator stays on `/a`.
- Older code had the same rollback for a transport error. The new `data.success` check makes it reachable
  for host refusals (for example "commit in progress"). Proof: result `/b`, only `/c` was sent.
- Fix: roll back to the last confirmed index, or read `workspace:getInfo`.

### D4 Moderate: the tests do not model the real host pushes

- `spec:3673` "ignores its own commit push" sends one push with the origin. The real host sends two for a
  new folder. The fake host never pushes by itself, so D1 is not seen.
- Fix: the fake host emits both pushes on commit when another folder is open.

### D5 Minor: destroy leaves `whenCommitSettled` pending

- Where: `svc:577` and `svc:595` leave the loop without `finishActivation`. Proof: not settled after 60 s.
- Effect: only at app teardown. Fix: resolve `attempt.settled` in `onDestroy`.

### D6 Minor: an empty real state keeps the old workspace name

- Where: `svc:657-658`. `syncFromBackend` also calls `appState.setWorkspaceInfo(null)`; this read does not.
- Sequence: during an activation a push reports no folder. The push is not synced (`svc:215-219`).
- Effect: `appState` can keep the removed folder. Proof: `setWorkspaceInfo` was called 0 times.

## Five logic questions

1. Silent failure: D1 reports "superseded" for a committed open. D3 shows the wrong folder.
2. User action: opening a second folder (D1); Add folder, then leaving (D2); two fast clicks (D3).
3. Input: no wrong answer found from paths or indices. The new integer guards stop `NaN` and `0.5`.
4. Dependency failure: a lost begin reply releases the attempt. A lost commit reply is reconciled
   without a resend. An unknown key keeps the gate closed (intended).
5. Missing: the plan does not say that a commit can send two pushes, one without an origin.

## Risk answers

- Endless wait, intended: host unreachable, or unknown key (AA4, plan 5.1 step 3). Eviction needs 64 newer
  begins, which one renderer cannot make while it waits. Reload or window destroy removes the service too.
  Disconnect wakes on reconnect. An open activation dialog does not block: the key is invalidated.
  Defects: D2 and D5. A sync that never ends was not reachable, because its RPC calls have timeouts.
- Call volume: at most `status`, `invalidate`, `getInfo` per round, backoff 1 s to 15 s, one timer.
  While a key is unknown, each good `getInfo` also repaints and calls the coordinator. After destroy the
  running round can still send one `invalidate`. Accepted.
- Ordinary callers: with no activation, `addFolder`, `addFolderByPath` and `removeFolder` behave as before.
  Tracked RPCs have timeouts and the debounce promise is released on clear and on fire. Change: D3.
- Unconfirmed or older folder: activation paints only from `getInfo`, guarded by `_switchId` and pending
  ordinary work. Defect only in D3.
- Own and foreign push: D1. A foreign push supersedes the attempt, as intended.

## Data flow

Claim (D2 can delay it) -> `begin`, picker with key and `pickOnly` (OK) -> `commit` (D1) ->
`status` / `invalidate` / `getInfo` (D2, D5, D6) -> result to the caller (D1).

## Requirements fulfilment

- COMPLETE: 5.1 API and `pickOnly`; AA3 (tested with a debounce and two calls in flight); AA4 and AC3;
  timeout stays unsettled with no resend; AE2 (no `GithubSetupService`).
- PARTIAL: success after a confirmed active result (D1); debounced switch honors `data.success` (D3).

## Tests (risk 6)

- The new API tests cannot compile without the change. The `data.success` test fails with the old
  transport-only check (by reading). I did not revert source, so this is not shown by a run.
- `spec:3264` "deduplicates a path" replaces the list from a fake host that already removes duplicates.
  It does not test renderer deduplication.
- `spec:3276` "ignores invalid indices" uses an empty list, so only the `NaN` cases need the new guard.
- `spec:3673`: see D4.

## What was run, and what is not proven

- `electron-layout.service.spec.ts`: 159 of 159 passed.
- Temporary `zz-review-b8b1.spec.ts` (5 sequences for D1, D2, D3, D5, D6): ran, then deleted.
- Not run: tsc, eslint, diagnostics, the real Electron app. D1 rests on the host and provider code plus
  a fake host in the same push order. No end-to-end run with the real host exists.
- Not checked: hosts other than Electron, and the files of other lanes.

## Verdict

- Recommendation: REVISE. Confidence: HIGH for D1 to D3. Top risk: opening a second folder succeeds on the host, but the caller is told it was superseded.

Verdict: REVISE
